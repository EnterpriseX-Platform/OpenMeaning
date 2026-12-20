import { describe, expect, it } from "vitest";
import { canonicalJson, compileRelease, parseOntology, Release, releaseHash, validateOntology, verifyRelease, type OntologyT } from "../src/index.js";

/** Invoices in an ERP, customers in a CRM, one link with an inverse. */
function finance(): OntologyT {
  return parseOntology({
    spec: "openmeaning/1",
    name: "finance",
    languages: ["en", "th"],
    sources: { erp: { connection: "erp-finance", dialect: "postgres" }, crm: { connection: "crm-main" }, docs: { kind: "documents", connection: "grephi" } },
    tables: [
      { name: "invoices", columns: [{ name: "invoice_id" }, { name: "customer_code" }, { name: "amount" }, { name: "currency_code" }], status: "published" },
      { name: "customers", columns: [{ name: "customer_code" }, { name: "name" }], status: "published" },
    ],
    objects: [
      {
        id: "invoice",
        label: { en: "Invoice", th: "ใบแจ้งหนี้" },
        source: "erp",
        table: "invoices",
        key: ["invoice_id"],
        properties: {
          invoice_id: { column: "invoice_id" },
          amount: { money: { amount: "amount", currency: "currency_code" }, sensitivity: "confidential" },
          customer_code: { column: "customer_code", label: { en: "Customer code", th: "รหัสลูกค้า" } },
        },
        links: [{ id: "customer", to: "customer", match: { from: "customer_code", to: "customer_code" }, inverse: { id: "invoices", label: { en: "Invoices", th: "ใบแจ้งหนี้" } } }],
        actions: [{ id: "request_review", executor: "oneweb.finance.review" }],
        status: "published",
      },
      {
        id: "customer",
        label: { en: "Customer", th: "ลูกค้า" },
        source: "crm",
        table: "customers",
        key: ["customer_code"],
        properties: { customer_code: { column: "customer_code", label: { en: "Customer code", th: "รหัสลูกค้า" } }, name: { column: "name" }, terms: { fact: true, type: "integer" } },
        status: "published",
      },
    ],
  });
}

const errors = (o: OntologyT) => validateOntology(o).filter((i) => i.level === "error").map((i) => i.code);

describe("object types", () => {
  it("validate when every reference holds", () => {
    expect(errors(finance())).toEqual([]);
  });

  it("find unknown sources, columns, keys, links and property kinds", () => {
    const o = finance();
    const inv = o.objects[0]!;
    inv.source = "nowhere";
    inv.properties.bad = { column: "nope", sensitivity: "internal", authority: "source" };
    inv.properties.both = { column: "amount", fact: true, type: "number", sensitivity: "internal", authority: "source" };
    inv.properties.cash = { money: { amount: "amount" }, sensitivity: "internal", authority: "source" };
    inv.key = ["amount"];
    inv.links.push({ id: "vendor", to: "vendor", cardinality: "many_to_one", match: { from: "x", to: "y" } });
    inv.links.push({ id: "loose", to: "customer", cardinality: "many_to_one" });
    o.objects[1]!.source = "docs";
    o.objects[1]!.properties.guess = { fact: true, sensitivity: "internal", authority: "source" };
    expect(errors(o)).toEqual(
      expect.arrayContaining(["unknown_source", "source_kind", "unknown_column", "property_kind", "money_currency", "key_kind", "unknown_object", "link_kind", "fact_type"]),
    );
  });

  it("refuse an inverse name the target already uses", () => {
    const o = finance();
    o.objects[0]!.links[0]!.inverse = { id: "name" };
    expect(errors(o)).toContain("inverse_name");
  });
});

describe("compileRelease", () => {
  it("writes both directions of a link, a name index in every language and a hash of the content", async () => {
    const { release, issues } = await compileRelease(finance(), { version: 3, compiler: "test" });
    expect(issues).toEqual([]);
    expect(Release.parse(release)).toEqual(release);
    expect(release!.objects.map((x) => x.id)).toEqual(["customer", "invoice"]);
    expect(release!.links.map((l) => [l.id, l.cardinality, l.inverse])).toEqual([
      ["customer.invoices", "one_to_many", "invoice.customer"],
      ["invoice.customer", "many_to_one", "customer.invoices"],
    ]);
    expect(Object.keys(release!.sources)).toEqual(["crm", "erp"]);
    expect(release!.names.th!["ใบแจ้งหนี้"]).toEqual([
      { kind: "link", id: "customer.invoices" },
      { kind: "object", id: "invoice" },
    ]);
    expect(release!.names.en!["customer code"]).toHaveLength(2);
    expect(release!.objects[1]!.properties.amount).toEqual({ money: { amount: "amount", currency: "currency_code" }, sensitivity: "confidential", authority: "source" });
    expect(release!.hash).toBe(await releaseHash(release!));
  });

  it("gives the same hash every time, and a different one for a different version", async () => {
    const a = (await compileRelease(finance(), { version: 1, compiler: "test" })).release!;
    const b = (await compileRelease(finance(), { version: 1, compiler: "test" })).release!;
    const c = (await compileRelease(finance(), { version: 2, compiler: "test" })).release!;
    expect(a.hash).toBe(b.hash);
    expect(c.hash).not.toBe(a.hash);
  });

  it("leaves drafts out, and refuses a published link to one", async () => {
    const o = finance();
    o.objects[1]!.status = "draft";
    const { release, issues } = await compileRelease(o, { version: 1, compiler: "test" });
    expect(release).toBeUndefined();
    expect(issues.map((i) => i.code)).toEqual(["link_left_out"]);
    expect((await compileRelease(o, { version: 1, compiler: "test", includeDrafts: true })).release?.objects).toHaveLength(2);
  });
});

describe("verifyRelease", () => {
  it("accepts a release as compiled and refuses one edited afterwards", async () => {
    const r = (await compileRelease(finance(), { version: 1, compiler: "test" })).release!;
    expect((await verifyRelease(JSON.parse(JSON.stringify(r)))).problems).toEqual([]);
    const edited = JSON.parse(JSON.stringify(r));
    edited.objects[0].properties.name.sensitivity = "public";
    expect((await verifyRelease(edited)).problems[0]).toContain("hashes to");
    expect((await verifyRelease({ ...r, surprise: 1 })).problems.length).toBeGreaterThan(0);
  });
});

describe("canonicalJson", () => {
  it("sorts keys by UTF-8 bytes, drops undefined and has no whitespace", () => {
    expect(canonicalJson({ b: 1, a: [1, { d: undefined, c: "ไทย" }], "": 0, "\u{1F600}": 0 })).toBe('{"a":[1,{"c":"ไทย"}],"b":1,"":0,"\u{1F600}":0}');
  });
});
