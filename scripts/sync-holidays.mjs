// 内閣府「国民の祝日」CSV → src/data/holidays.json 変換
// 実行: npm run sync:holidays（毎年2月の翌年分追加後、および月次チェックで実行）
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CSV_URL = "https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv";
const PAGE_URL = "https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html";

const res = await fetch(CSV_URL);
if (!res.ok) throw new Error(`fetch failed: ${res.status}`);
const text = new TextDecoder("shift_jis").decode(await res.arrayBuffer());

const holidays = {};
for (const line of text.split(/\r?\n/).slice(1)) {
  const [rawDate, rawName] = line.split(",");
  if (!rawDate || !rawName) continue;
  const m = rawDate.trim().match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (!m) continue;
  const date = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  holidays[date] = rawName.trim();
}

const dates = Object.keys(holidays).sort();
if (dates.length < 800) throw new Error(`too few rows: ${dates.length}`);
const first = dates[0];
const last = dates[dates.length - 1];

const out = {
  source_url: CSV_URL,
  page_url: PAGE_URL,
  fetched_at: new Date().toISOString(),
  coverage: { from: `${first.slice(0, 4)}-01-01`, to: `${last.slice(0, 4)}-12-31` },
  holidays,
};

const dest = join(dirname(fileURLToPath(import.meta.url)), "../src/data/holidays.json");
writeFileSync(dest, `${JSON.stringify(out, null, 2)}\n`);
console.log(
  `wrote ${dest}: ${dates.length} holidays, coverage ${out.coverage.from}..${out.coverage.to}`,
);
