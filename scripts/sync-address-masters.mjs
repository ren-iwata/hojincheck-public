// 住所マスター同期（normalize_address・REQ-004）
// 入力: ABR町字マスター全国版 + 日本郵便 郵便番号データ（公式配布）
// 出力: data/address-masters/    … R2アップロード用レイアウト（meta.json / pref/NN.json / zip/NN.json）
//       src/data/address_cities.json   … 同梱の市区町村インデックス（都道府県推定・市区町村解決用）
//       src/data/address_fixture.json  … 同梱の開発・テスト用フィクスチャ（収録地域限定・実データ抜粋）
// 使い方: node scripts/sync-address-masters.mjs [--download]
//   --download で公式配布から再取得（月次更新）。
//   省略時は data/masters/ の既存CSVから再生成のみ行う。

import { execFileSync } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MASTERS_DIR = join(ROOT, "data", "masters");
const OUT_DIR = join(ROOT, "data", "address-masters");
const FETCH_META = join(MASTERS_DIR, "fetch_meta.json");

// 公式配布URL（日本郵便は2026-07確認のリダイレクト後URL）
const ABR_TOWN_URL = "https://data.address-br.digital.go.jp/mt_town/mt_town_all.csv.zip";
const KENALL_URL =
  "https://www.post.japanpost.jp/service/search/zipcode/download/utf/zip/utf_ken_all.zip";

// フィクスチャ収録地域（lg_code先頭5桁）: 千代田区・横浜市中区（政令指定都市）・
// 余市郡余市町（郡部）・京都市中京区（通り名）・府中市×2（市名重複の曖昧ケース）
const FIXTURE_LG5 = new Set(["13101", "14104", "01408", "26104", "13206", "34208"]);

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQ = false;
      } else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

async function* csvRows(path) {
  const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  let first = true;
  for await (let line of rl) {
    if (first) {
      line = line.replace(/^﻿/, "");
      first = false;
    }
    if (line.trim().length === 0) continue;
    yield parseCsvLine(line);
  }
}

async function download() {
  await mkdir(MASTERS_DIR, { recursive: true });
  for (const [url, zipName] of [
    [ABR_TOWN_URL, "mt_town_all.csv.zip"],
    [KENALL_URL, "utf_ken_all.zip"],
  ]) {
    const dest = join(MASTERS_DIR, zipName);
    console.log(`download: ${url}`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
    await writeFile(dest, Buffer.from(await res.arrayBuffer()));
    execFileSync("unzip", ["-o", "-q", dest, "-d", MASTERS_DIR]);
  }
  await writeFile(
    FETCH_META,
    JSON.stringify(
      { fetched_at: new Date().toISOString(), abr_url: ABR_TOWN_URL, kenall_url: KENALL_URL },
      null,
      2,
    ),
  );
}

async function fileDate(path) {
  const s = await stat(path);
  return s.mtime.toISOString().slice(0, 10);
}

async function main() {
  if (process.argv.includes("--download")) await download();

  const townCsv = join(MASTERS_DIR, "mt_town_all.csv");
  const kenallCsv = join(MASTERS_DIR, "utf_ken_all.csv");
  for (const p of [townCsv, kenallCsv]) {
    if (!existsSync(p)) throw new Error(`${p} がありません。--download を付けて実行してください`);
  }

  let fetchedAt = new Date().toISOString();
  if (existsSync(FETCH_META)) {
    fetchedAt = JSON.parse(await readFile(FETCH_META, "utf8")).fetched_at;
  }

  // ---- ABR町字マスター（全国） ----
  // 採用: machiaza_type 1(大字・町)/2(丁目)/5(道路方式町名)。3(小字)/4(大字なし)は対象外（v1粒度=拘束2）。
  // ablt_date（廃止日）ありは除外。市区町村インデックスは全行から採取。
  const cities = new Map(); // lg6 -> {county, city, ward}
  const townsByLg = new Map(); // lg6 -> [ [id7, type, oaza, chomeNum, chomeName, kana], ... ]
  const seenTown = new Set();
  let header = null;
  let townRows = 0;
  for await (const row of csvRows(townCsv)) {
    if (!header) {
      header = Object.fromEntries(row.map((h, i) => [h, i]));
      continue;
    }
    const g = (name) => row[header[name]] ?? "";
    const lg = g("lg_code");
    if (!cities.has(lg)) {
      cities.set(lg, { county: g("county"), city: g("city"), ward: g("ward") });
    }
    const type = g("machiaza_type");
    if (type !== "1" && type !== "2" && type !== "5") continue;
    if (g("ablt_date")) continue;
    const oaza = g("oaza_cho");
    if (!oaza) continue;
    const key = `${lg}:${g("machiaza_id")}`;
    if (seenTown.has(key)) continue;
    seenTown.add(key);
    const entry = [
      g("machiaza_id"),
      Number(type),
      oaza,
      g("chome_number") ? Number(g("chome_number")) : 0,
      g("chome"),
      g("oaza_cho_kana"),
    ];
    if (!townsByLg.has(lg)) townsByLg.set(lg, []);
    townsByLg.get(lg).push(entry);
    townRows++;
  }

  const lg5to6 = new Map();
  for (const lg of cities.keys()) lg5to6.set(lg.slice(0, 5), lg);

  // ---- 日本郵便 郵便番号データ（utf_ken_all: 1レコード1行） ----
  const zipsByLg = new Map(); // lg6 -> [ [zip7, town字面], ... ]
  const zipIndex = new Map(); // zip7 -> [ [lg6, town字面], ... ]
  const seenZip = new Set();
  let zipRows = 0;
  let unmatchedLg = 0;
  for await (const row of csvRows(kenallCsv)) {
    const lg5 = row[0];
    const zip = row[2];
    const town = row[8];
    const lg6 = lg5to6.get(lg5);
    if (!lg6) {
      unmatchedLg++;
      continue;
    }
    const key = `${lg6}:${zip}:${town}`;
    if (seenZip.has(key)) continue;
    seenZip.add(key);
    if (!zipsByLg.has(lg6)) zipsByLg.set(lg6, []);
    zipsByLg.get(lg6).push([zip, town]);
    if (!zipIndex.has(zip)) zipIndex.set(zip, []);
    zipIndex.get(zip).push([lg6, town]);
    zipRows++;
  }

  const meta = {
    generated_at: new Date().toISOString(),
    fetched_at: fetchedAt,
    abr: { url: ABR_TOWN_URL, file_date: await fileDate(townCsv) },
    kenall: { url: KENALL_URL, file_date: await fileDate(kenallCsv) },
    counts: { cities: cities.size, towns: townRows, zip_rows: zipRows },
  };

  // ---- 出力1: 同梱の市区町村インデックス ----
  const cityArr = [...cities.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([lg, c]) => [lg, c.county, c.city, c.ward]);
  await mkdir(join(ROOT, "src", "data"), { recursive: true });
  await writeFile(
    join(ROOT, "src", "data", "address_cities.json"),
    JSON.stringify({ meta, cities: cityArr }),
  );

  // ---- 出力2: R2アップロード用シャード ----
  const prefShard = (prefCode) => {
    const cs = [...cities.entries()]
      .filter(([lg]) => lg.startsWith(prefCode))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([lg, c]) => ({
        lg,
        county: c.county,
        city: c.city,
        ward: c.ward,
        towns: townsByLg.get(lg) ?? [],
        zips: zipsByLg.get(lg) ?? [],
      }));
    return { pref_code: prefCode, cities: cs };
  };
  await mkdir(join(OUT_DIR, "pref"), { recursive: true });
  await mkdir(join(OUT_DIR, "zip"), { recursive: true });
  const prefCodes = [...new Set([...cities.keys()].map((lg) => lg.slice(0, 2)))].sort();
  for (const pc of prefCodes) {
    await writeFile(join(OUT_DIR, "pref", `${pc}.json`), JSON.stringify(prefShard(pc)));
  }
  const zipGroups = new Map();
  for (const [zip, entries] of zipIndex) {
    const g = zip.slice(0, 2);
    if (!zipGroups.has(g)) zipGroups.set(g, {});
    zipGroups.get(g)[zip] = entries;
  }
  for (const [g, obj] of zipGroups) {
    await writeFile(join(OUT_DIR, "zip", `${g}.json`), JSON.stringify({ zips: obj }));
  }
  await writeFile(join(OUT_DIR, "meta.json"), JSON.stringify(meta, null, 2));

  // ---- 出力3: 同梱フィクスチャ（収録地域限定の実データ抜粋） ----
  const fixturePrefs = {};
  const fixtureZipIndex = {};
  for (const lg5 of FIXTURE_LG5) {
    const lg6 = lg5to6.get(lg5);
    if (!lg6) throw new Error(`フィクスチャ地域 ${lg5} がマスターに見つかりません`);
    const pc = lg6.slice(0, 2);
    if (!fixturePrefs[pc]) fixturePrefs[pc] = { pref_code: pc, cities: [] };
    const c = cities.get(lg6);
    fixturePrefs[pc].cities.push({
      lg: lg6,
      county: c.county,
      city: c.city,
      ward: c.ward,
      towns: townsByLg.get(lg6) ?? [],
      zips: zipsByLg.get(lg6) ?? [],
    });
    for (const [zip, town] of zipsByLg.get(lg6) ?? []) {
      if (!fixtureZipIndex[zip]) fixtureZipIndex[zip] = [];
      fixtureZipIndex[zip].push([lg6, town]);
    }
  }
  await writeFile(
    join(ROOT, "src", "data", "address_fixture.json"),
    JSON.stringify({
      meta,
      note: "開発・テスト用フィクスチャ（実マスターの収録地域限定抜粋）。全国データはR2（data/address-masters/）。",
      areas: [...FIXTURE_LG5].sort(),
      prefs: fixturePrefs,
      zip_index: fixtureZipIndex,
    }),
  );

  console.log(JSON.stringify(meta.counts));
  console.log(`unmatched ken_all lg5: ${unmatchedLg}`);
  console.log(
    "done: data/address-masters/, src/data/address_cities.json, src/data/address_fixture.json",
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
