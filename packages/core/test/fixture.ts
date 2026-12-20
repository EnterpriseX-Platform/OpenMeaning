import { parseOntology, type OntologyT } from "../src/index.js";

/** A small bilingual ontology used across the core tests. */
export function sample(): OntologyT {
  return parseOntology({
    spec: "openmeaning/1",
    name: "budget",
    languages: ["en", "th"],
    dialect: "sqlite",
    tables: [
      {
        name: "agencies",
        description: { en: "Government agencies", th: "หน่วยงานรัฐ" },
        columns: [
          { name: "agency_code", type: "text", meaning: { en: "Agency code", th: "รหัสหน่วยงาน" } },
          { name: "agency_name", type: "text", meaning: { en: "Agency name", th: "ชื่อหน่วยงาน" } },
        ],
        status: "published",
      },
      {
        name: "budget_requests",
        description: { en: "Budget requests for FY2569", th: "คำของบประมาณ ปีงบประมาณ 2569" },
        family: { id: "budget_requests", period: "FY2569" },
        columns: [
          { name: "request_id", type: "text", meaning: { en: "Request id", th: "รหัสคำขอ" } },
          { name: "agency_code", type: "text", meaning: { en: "Agency", th: "หน่วยงาน" } },
          { name: "amount", type: "number", unit: "THB", format: "currency", meaning: { en: "Amount requested", th: "วงเงินที่ขอ" } },
          {
            name: "status",
            type: "text",
            meaning: { en: "Review status", th: "สถานะการพิจารณา" },
            values: { approved: { en: "Approved", th: "อนุมัติ" }, cut: { en: "Cut", th: "ตัดลด" } },
          },
        ],
        status: "published",
      },
    ],
    entities: [
      { id: "agency", label: { en: "Agency", th: "หน่วยงาน" }, aliases: { en: ["department"], th: ["ส่วนราชการ"] }, table: "agencies", key: ["agency_code"], labelColumn: "agency_name", status: "published" },
      { id: "budget_request", label: { en: "Budget request", th: "คำของบประมาณ" }, table: "budget_requests", key: ["request_id"], status: "published" },
    ],
    relations: [
      { from: { table: "budget_requests", columns: ["agency_code"] }, to: { table: "agencies", columns: ["agency_code"] }, cardinality: "many_to_one", label: "submitted by", status: "published" },
    ],
    metrics: [
      {
        id: "total_requested",
        label: { en: "Total requested", th: "วงเงินที่ขอรวม" },
        definition: { en: "Sum of all requested amounts, FY2569", th: "ผลรวมวงเงินที่ขอทั้งหมด ปีงบประมาณ 2569" },
        aliases: { en: ["requested budget"], th: ["งบที่ขอ"] },
        unit: "currency",
        currency: "THB",
        sql: "SELECT SUM(amount) AS value FROM budget_requests",
        tables: ["budget_requests"],
        status: "published",
      },
      {
        id: "approval_rate",
        label: { en: "Approval rate", th: "อัตราการอนุมัติ" },
        definition: { en: "Share of requests approved", th: "สัดส่วนคำขอที่อนุมัติ" },
        excludes: { en: ["approval time"] },
        unit: "percent",
        sql: "SELECT AVG(CASE WHEN status = 'approved' THEN 1.0 ELSE 0 END) AS value FROM budget_requests",
        tables: ["budget_requests"],
        target: 0.8,
        direction: "higher",
        status: "published",
      },
    ],
  });
}
