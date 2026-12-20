// Builds examples/thai-budget/budget.db: a small, FICTIONAL Thai government budget database.
// Every agency, project and figure is made up. The same seed always gives the same file, so `check` is repeatable.
//
//   node examples/thai-budget/make-db.mjs [out.db]
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openWritableSqlite } from "../lib/sqlite-writer.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] ?? path.join(here, "budget.db");
if (existsSync(out)) rmSync(out);

let seed = 2569;
const rand = () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const between = (a, b) => a + Math.floor(rand() * (b - a + 1));

const provinces = [
  ["10", "กรุงเทพมหานคร", "Bangkok", "C"],
  ["50", "เชียงใหม่", "Chiang Mai", "N"],
  ["40", "ขอนแก่น", "Khon Kaen", "NE"],
  ["30", "นครราชสีมา", "Nakhon Ratchasima", "NE"],
  ["90", "สงขลา", "Songkhla", "S"],
  ["83", "ภูเก็ต", "Phuket", "S"],
  ["20", "ชลบุรี", "Chon Buri", "E"],
  ["65", "พิษณุโลก", "Phitsanulok", "N"],
  ["34", "อุบลราชธานี", "Ubon Ratchathani", "NE"],
  ["71", "กาญจนบุรี", "Kanchanaburi", "W"],
];
const ministries = [
  ["กระทรวงศึกษาธิการ", "Education"],
  ["กระทรวงสาธารณสุข", "Public Health"],
  ["กระทรวงคมนาคม", "Transport"],
  ["กระทรวงเกษตรและสหกรณ์", "Agriculture"],
  ["กระทรวงมหาดไทย", "Interior"],
  ["กระทรวงดิจิทัลเพื่อเศรษฐกิจและสังคม", "Digital Economy"],
];
const agencyKinds = [
  ["สำนักงาน", "Office of"],
  ["กรม", "Department of"],
  ["ศูนย์", "Centre for"],
  ["สถาบัน", "Institute of"],
];
const topics = [
  ["พัฒนาชนบท", "Rural Development"],
  ["ส่งเสริมการเรียนรู้", "Learning Promotion"],
  ["บริการสุขภาพ", "Health Services"],
  ["ทางหลวงท้องถิ่น", "Local Highways"],
  ["น้ำและชลประทาน", "Water and Irrigation"],
  ["ข้อมูลภาครัฐ", "Government Data"],
  ["เกษตรอัจฉริยะ", "Smart Farming"],
  ["ความปลอดภัยสาธารณะ", "Public Safety"],
];

const db = await openWritableSqlite(out);
db.exec(`
CREATE TABLE provinces (
  province_code TEXT PRIMARY KEY,
  name_th TEXT NOT NULL,
  name_en TEXT NOT NULL,
  region TEXT NOT NULL
);
CREATE TABLE agencies (
  agency_code TEXT PRIMARY KEY,
  name_th TEXT NOT NULL,
  name_en TEXT NOT NULL,
  ministry_en TEXT NOT NULL,
  province_code TEXT NOT NULL
);
CREATE TABLE budget_requests (
  request_id TEXT PRIMARY KEY,
  fiscal_year INTEGER NOT NULL,
  agency_code TEXT NOT NULL REFERENCES agencies(agency_code),
  project_name TEXT NOT NULL,
  budget_class TEXT NOT NULL,
  requested_thb REAL NOT NULL,
  approved_thb REAL,
  status TEXT NOT NULL,
  submitted_on TEXT NOT NULL
);
CREATE TABLE budget_requests_fy2568 (
  request_id TEXT PRIMARY KEY,
  fiscal_year INTEGER NOT NULL,
  agency_code TEXT NOT NULL REFERENCES agencies(agency_code),
  project_name TEXT NOT NULL,
  budget_class TEXT NOT NULL,
  requested_thb REAL NOT NULL,
  approved_thb REAL,
  status TEXT NOT NULL,
  submitted_on TEXT NOT NULL
);
CREATE TABLE disbursements (
  disbursement_id INTEGER PRIMARY KEY,
  request_id TEXT NOT NULL,
  fiscal_month TEXT NOT NULL,
  amount_thb REAL NOT NULL
);
`);

// One transaction: a commit per row would take a minute on some disks.
db.exec("BEGIN");
const insProv = db.prepare("INSERT INTO provinces VALUES (?, ?, ?, ?)");
for (const p of provinces) insProv.run(...p);

const agencies = [];
const insAg = db.prepare("INSERT INTO agencies VALUES (?, ?, ?, ?, ?)");
for (let i = 0; i < 24; i++) {
  const [mTh, mEn] = ministries[i % ministries.length];
  const [kTh, kEn] = pick(agencyKinds);
  const [tTh, tEn] = topics[i % topics.length];
  const code = `AG${String(101 + i)}`;
  agencies.push(code);
  insAg.run(code, `${kTh}${tTh} ${i + 1}`, `${kEn} ${tEn} ${i + 1}`, mEn, pick(provinces)[0]);
}

const classes = [
  ["PER", 0.18],
  ["OPS", 0.32],
  ["INV", 0.3],
  ["SUB", 0.15],
  ["OTH", 0.05],
];
const pickClass = () => {
  let r = rand();
  for (const [c, w] of classes) if ((r -= w) <= 0) return c;
  return "OTH";
};

function requests(table, year, count, prefix) {
  const ins = db.prepare(`INSERT INTO ${table} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const rows = [];
  for (let i = 0; i < count; i++) {
    const cls = pickClass();
    const requested = Math.round((cls === "INV" ? between(8, 220) : between(1, 60)) * 100000);
    const r = rand();
    const status = r < 0.58 ? "approved" : r < 0.86 ? "cut" : r < 0.95 ? "rejected" : "pending";
    const approved = status === "approved" ? requested : status === "cut" ? Math.round(requested * (0.55 + rand() * 0.35)) : status === "rejected" ? 0 : null;
    const [tTh] = pick(topics);
    const id = `${prefix}-${String(i + 1).padStart(4, "0")}`;
    const month = String(between(1, 12)).padStart(2, "0");
    const day = String(between(1, 28)).padStart(2, "0");
    ins.run(id, year, pick(agencies), `โครงการ${tTh} ระยะที่ ${between(1, 4)}`, cls, requested, approved, status, `${year - 544}-${month}-${day}`);
    rows.push({ id, approved });
  }
  return rows;
}
const fy69 = requests("budget_requests", 2569, 420, "R69");
requests("budget_requests_fy2568", 2568, 380, "R68");

// Disbursements: the FY2569 approved requests, paid month by month (October = month 1 of the Thai fiscal year).
const insD = db.prepare("INSERT INTO disbursements (request_id, fiscal_month, amount_thb) VALUES (?, ?, ?)");
const months = ["2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05"];
for (const r of fy69) {
  if (!r.approved) continue;
  const share = 0.35 + rand() * 0.5;
  const parts = between(1, 5);
  for (let k = 0; k < parts; k++) insD.run(r.id, months[Math.min(months.length - 1, between(0, 7))], Math.round((r.approved * share) / parts));
}

db.exec("COMMIT");
db.close();
console.log(`Wrote ${out} (fictional data).`);
