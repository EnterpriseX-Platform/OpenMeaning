import { describe, it, expect } from "vitest";
import { matchMetrics, nameScore, tokenize } from "../src/index.js";

describe("tokenize", () => {
  it("segments Thai into words and drops stop words", () => {
    const t = tokenize("อัตราเบิกจ่ายสะสมงบลงทุน");
    expect(t.length).toBeGreaterThan(2);
    expect(t.join("")).toContain("เบิก");
  });
  it("stems English plurals and gerunds", () => {
    expect(tokenize("projects")).toEqual(tokenize("project"));
    expect(tokenize("Disbursements")).toEqual(tokenize("disbursement"));
  });
  it("keeps fiscal years", () => {
    expect(tokenize("FY2569 paid")).toContain("2569");
  });
});


describe("matchMetrics: the name a text holds", () => {
  const disbursement = { label: "Cumulative investment disbursement rate FY2569", aliases: ["cumulative investment disbursement", "อัตราเบิกจ่ายสะสมงบลงทุน"], labelI18n: { th: "อัตราเบิกจ่ายสะสมงบลงทุน ปีงบประมาณ 2569" } };
  const unpaid = { label: "Committed but unpaid investment FY2569", aliases: ["committed but unpaid"] };
  const count = { label: "FY2569 procurement projects", aliases: ["procurement projects"] };
  const M = [disbursement, unpaid, count];
  const best = (text: string) => matchMetrics(M, text, { minScore: 0.5 })[0];

  it("matches the metric a label names, in English and Thai", () => {
    expect(best("Cumulative investment disbursement vs target")?.metric).toBe(disbursement);
    expect(best("Committed but unpaid")?.metric).toBe(unpaid);
    expect(best("อัตราเบิกจ่ายสะสมงบลงทุน ปีงบประมาณ 2569")?.metric).toBe(disbursement);
  });
  it("does not match an unrelated label", () => {
    expect(matchMetrics(M, "Headcount by department")).toEqual([]);
    expect(matchMetrics(M, "")).toEqual([]);
  });
  it("refuses a different fiscal year", () => {
    expect(nameScore(tokenize("investment disbursement rate FY2568"), tokenize("investment disbursement rate FY2569"))).toBe(0);
    expect(matchMetrics(M, "Cumulative investment disbursement rate FY2568", { minScore: 0.5 })).toEqual([]);
  });
  it("finds an alias inside a long paragraph, but not a one-word overlap", () => {
    const brief = "Build an executive app. KPIs: cumulative investment disbursement vs target (target 100%); share of annual investment paid in Q4; committed but unpaid investment.";
    const found = matchMetrics(M, brief, { minScore: 0.5 }).map((m) => m.metric);
    expect(found).toContain(disbursement);
    expect(found).toContain(unpaid);
    expect(found).not.toContain(count);
  });
  it("reports what it matched on", () => {
    expect(best("committed but unpaid")?.matchedOn).toBe("committed but unpaid");
  });
});

describe("matchMetrics — a match needs evidence of the figure", () => {
  // Found by mb-verify --repair on the municipality app (2026-10-16): a property-tax KPI was rewired to a revenue metric.
  const metrics = [
    { label: "อัตราจัดเก็บรายได้รวม ปีงบประมาณ 2569", aliases: ["Revenue Collection Rate", "collection rate", "อัตราจัดเก็บรายได้"] },
    { label: "สัดส่วนบุคลากรที่จะเกษียณภายใน 5 ปี ปี 2569", aliases: ["Retirement Wave 5Y", "เกษียณใน 5 ปี"] },
  ];
  // 0.62: the score a KPI label must reach before a metric replaces its query (apply.ts SUBSTITUTE_MIN_SCORE).
  const hit = (text: string) => matchMetrics(metrics, text, { minScore: 0.62 })[0]?.metric.label;

  it("a number and the word for a year in common are not a match", () => {
    expect(hit("สัดส่วนค้างชำระเขต 4 และ 5 ปี 2569")).toBeUndefined();
    expect(hit("District 4 and 5 arrears, 5 year view")).toBeUndefined();
  });
  it("a one-word name does not capture a text that adds another measure word", () => {
    expect(hit("Average Collection Rate FY2569")).toBeUndefined();
  });
  it("the Thai word for rate is as generic as rate", () => {
    const m = [{ label: "อัตรารายได้", aliases: [] }];
    expect(matchMetrics(m, "อัตราการดูดซับเฉลี่ย งบลงทุน (จากค่าเฉลี่ยรายบรรทัด)", { minScore: 0.62 })).toEqual([]);
  });
  it("the name itself, with or without its year, still matches", () => {
    expect(hit("Collection rate")).toContain("อัตราจัดเก็บรายได้รวม");
    expect(hit("Revenue Collection Rate FY2569")).toContain("อัตราจัดเก็บรายได้รวม");
    expect(hit("เกษียณใน 5 ปี")).toContain("เกษียณ");
  });
});

describe("a narrower figure is not the metric", () => {
  const m = { label: "จำนวนเรื่องร้องเรียน ปี 2569", aliases: ["จำนวนเรื่องร้องเรียน"] };
  it("keeps Thai words whole (sara am survives NFKC)", () => {
    expect(tokenize("จำนวนเรื่องร้องเรียน")).toContain("จำนวน");
  });
  it("does not take flood complaints for all complaints, but takes the metric's own name", () => {
    expect(matchMetrics([m], "จำนวนเรื่องร้องเรียนน้ำท่วม/ระบายน้ำ ก.ย. 2569", { minScore: 0.62 })).toHaveLength(0);
    expect(matchMetrics([m], "จำนวนเรื่องร้องเรียน 2569", { minScore: 0.62 })).toHaveLength(1);
  });
  it("a one-word Thai alias the segmenter splits does not capture a long label about something else", () => {
    const flood = { label: "Flood Incidents FY2569", aliases: ["น้ำท่วม", "flood incidents"] };
    expect(matchMetrics([flood], "จำนวนคำร้องน้ำท่วม/ระบายน้ำที่เกิน SLA ส.ค.–ต.ค. ปี 2569")).toEqual([]);
    expect(matchMetrics([flood], "flood incidents from drainage assets this year across every zone and community of the whole city, counted per district")).toHaveLength(1);
  });
});

describe("a plural and its singular are one word", () => {
  // tm05 (2026-12-18): "operating reserves" stemmed to "reserv" and missed the metric named "reserve cover".
  it("stems -s and -es plurals the way the singular stays", () => {
    expect(tokenize("reserves")).toEqual(tokenize("reserve"));
    expect(tokenize("sources")).toEqual(tokenize("source"));
    expect(tokenize("sales")).toEqual(tokenize("sale"));
    expect(tokenize("taxes")).toEqual(tokenize("tax"));
    expect(tokenize("branches")).toEqual(tokenize("branch"));
    expect(tokenize("communities")).toEqual(tokenize("community"));
  });
  it("leaves -ss, -us and -is words whole, so their plurals still meet them", () => {
    expect(tokenize("businesses")).toEqual(tokenize("business"));
    expect(tokenize("statuses")).toEqual(tokenize("status"));
    expect(tokenize("analysis")).toEqual(["analysis"]);
  });
  it("a plural of rate is as generic as rate", () => {
    expect(tokenize("collection rates")).toEqual(tokenize("collection rate"));
  });
  it("finds the metric a question names in the plural", () => {
    const reserve = { label: "Reserve cover (months) FY2569", aliases: ["months of reserve cover"] };
    expect(matchMetrics([reserve], "How many months of operating reserves do we have at the end of FY2569?").map((h) => h.metric.label))
      .toEqual(["Reserve cover (months) FY2569"]);
  });
});

describe("the words of a question name no figure", () => {
  const communities = { label: "Number of communities", aliases: ["how many communities", "กี่ชุมชน"] };
  const reserve = { label: "Reserve cover (months) FY2569", aliases: ["months of reserve cover"] };

  it("an alias written as a question does not match every question that asks how many", () => {
    // tm05 (2026-12-18): the community count was the only metric named for a question about months of reserves.
    expect(matchMetrics([communities, reserve], "How many months of operating reserves do we have at the end of FY2569?").map((h) => h.metric.label))
      .toEqual(["Reserve cover (months) FY2569"]);
    expect(matchMetrics([communities], "How many tonnes of CO2 does the municipal vehicle fleet emit per year?")).toEqual([]);
    expect(matchMetrics([communities], "มีกี่โครงการที่ผลงานต่ำ")).toEqual([]);
  });
  it("still matches the question the alias was written for", () => {
    expect(matchMetrics([communities], "How many communities are there?")).toHaveLength(1);
    expect(matchMetrics([communities], "มีกี่ชุมชน")).toHaveLength(1);
  });
  it("drops the question words of every language", () => {
    expect(tokenize("How many orders did we have?")).toEqual(tokenize("orders"));
    expect(tokenize("มีกี่ชุมชน เท่าไร อะไรบ้าง")).not.toContain("กี่");
    expect(tokenize("收入是多少")).not.toContain("多少");
  });
  it("a long question is still read as a long text: the question words count towards its length", () => {
    // rc10: without them it would be scored name-to-name, and its extra words would sink the relief-cost metric.
    const relief = { label: "Relief cost against the P2 budget FY2569", aliases: ["Relief cost vs P2 budget"] };
    expect(matchMetrics([relief], "How does disaster relief spending compare with the P2 operating budget in FY2569?")).toHaveLength(1);
  });
});

describe("a negation on one side is the opposite figure", () => {
  // The bureau's must-fund metric has the alias "ตัดไม่ได้" (cannot be cut); a card "ดุลพินิจ (ตัดได้)" (can be cut)
  // shares every other word. And dpw's "งบลงทุนผูกพันแต่ยังไม่เบิก" (committed, not yet disbursed) was rewired to the
  // amount paid (metric-rebind-check, 2026-12-22).
  const mustFund = { label: "Must fund FY2570", aliases: ["ตัดไม่ได้"] };
  const paid = { label: "งบลงทุนที่เบิกจ่ายแล้ว", aliases: ["investment paid", "งบลงทุนเบิก"] };
  const unpaid = { label: "งบลงทุนที่ผูกพันแต่ยังไม่จ่าย", aliases: ["committed but unpaid", "งบลงทุนผูกพันยังไม่เบิก"] };

  it("does not take a figure for its opposite, in either direction", () => {
    expect(matchMetrics([mustFund], "ตัดได้")).toEqual([]);
    expect(matchMetrics([mustFund], "ตัดไม่ได้")).toHaveLength(1);
    expect(matchMetrics([paid, unpaid], "งบลงทุนผูกพันแต่ยังไม่เบิก", { minScore: 0.62 }).map((h) => h.metric)).toEqual([unpaid]);
    expect(matchMetrics([paid], "investment not paid")).toEqual([]);
  });
  it("the \"not\" of a question is not a negation", () => {
    const over = { label: "ส่วนที่เกินเพดาน", aliases: ["over the ceiling"] };
    expect(matchMetrics([over], "ส่วนที่เกินเพดานหรือไม่")).toHaveLength(1);
    expect(matchMetrics([over], "Is it over the ceiling or not?")).toHaveLength(1);
  });
  it("inside a long text a negation may belong to another sentence, but a negated name still needs one", () => {
    const brief = "Build an executive app for the investment budget. KPIs: investment paid against plan, and do not show staff names anywhere.";
    expect(matchMetrics([paid], brief).map((h) => h.metric)).toEqual([paid]);
    expect(matchMetrics([mustFund], "รายการที่ตัดได้ตามดุลพินิจ ของคำของบประมาณปี 2570 ทุกกระทรวง ทุกหน่วยงาน ทุกจังหวัด")).toEqual([]);
  });
  it("keeps a one-character Chinese negation", () => {
    expect(tokenize("未支付投资")).toContain("未");
  });
});
