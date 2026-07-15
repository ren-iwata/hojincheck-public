// 住所の要素分解・照合エンジン（normalize_address・REQ-004）
// v1粒度（拘束2）: 都道府県／市区町村／町字（大字・町名＋丁目）まで。
// 街区符号・住居番号・地番・小字・京都の通り名は解析対象外＝残余文字列として返す（推測補完なし）。
// 確度はresolve_company（D-027）と同思想の段階確度＋根拠ラベル（D-029）。
import citiesData from "../data/address_cities.json";
import type { AddressMaster, CityMaster, TownTuple } from "./address_master";
import {
  extractPostalCode,
  foldAddressFull,
  foldAddressStrict,
  formatZip,
  kanjiNumToInt,
  PREFECTURES,
} from "./jp_address";

export type MatchLevel = "town" | "city" | "prefecture" | "none";
export type ParsePass = "strict" | "normalized";

export interface ResolvedPref {
  code: string;
  name: string;
}
export interface ResolvedCity {
  /** ABR全国地方公共団体コード（6桁） */
  lg_code: string;
  /** 郡名＋市区町村名＋政令市区名の連結表示 */
  name: string;
  county: string | null;
  ward: string | null;
}
export interface ResolvedTown {
  /** ABR町字ID（7桁）。区内同名町（京都の通り名区別等）で一意化できない場合はnull */
  machiaza_id: string | null;
  /** 大字・町名＋丁目名 */
  name: string;
  /** 大字・町名のカナ */
  kana: string | null;
}

export type PostalStatus =
  | "match"
  | "city_match"
  | "mismatch"
  | "unknown_zip"
  | "not_in_input"
  | "not_verified";

export interface PostalCheck {
  status: PostalStatus;
  /** 入力された郵便番号（表示形式）。なければnull */
  input: string | null;
  /** 解決した町字（または市区町村既定）に対応する郵便番号（表示形式） */
  expected: string[];
  /** 入力郵便番号が実際に指す場所（不一致時の参考情報） */
  refers_to?: { lg_code: string; name: string }[];
}

export interface AddressParseResult {
  input: string;
  /** strict正規化（NFKC・空白除去・ハイフン統一）後の解析対象文字列（郵便番号除去後） */
  normalized: string;
  resolved: {
    prefecture: ResolvedPref | null;
    city: ResolvedCity | null;
    town: ResolvedTown | null;
  };
  /** 町字より後の未解析部分（地番・住居番号・ビル名等）。解釈・補完しない */
  residual: string;
  /** 市区町村と町字の間の未解析部分（京都の通り名等）。解釈しない */
  skipped: string | null;
  /** 市区町村が複数候補で一意化できない場合の候補（府中市等の同名市） */
  ambiguous_cities?: { lg_code: string; name: string }[];
  postal: PostalCheck;
  confidence: number;
  match: { level: MatchLevel; pass: ParsePass; labels: string[] };
}

// ---- 市区町村インデックス（同梱 address_cities.json から構築・モジュール内シングルトン） ----

interface CityIndexEntry {
  ks: string; // strict折りたたみキー
  kf: string; // full折りたたみキー
  uses: { lg: string; wardOnly: boolean }[];
}

interface CityIndex {
  entries: CityIndexEntry[];
  display: Map<string, string>; // lg -> 郡＋市＋区の連結表示
  row: Map<string, { county: string; city: string; ward: string }>;
}

const citiesJson = citiesData as unknown as {
  cities: [string, string, string, string][];
};

let cityIndexCache: CityIndex | null = null;

function buildCityIndex(): CityIndex {
  if (cityIndexCache) return cityIndexCache;
  const byVariant = new Map<string, { wardOnly: boolean; lg: string }[]>();
  const display = new Map<string, string>();
  const row = new Map<string, { county: string; city: string; ward: string }>();
  for (const [lg, county, city, ward] of citiesJson.cities) {
    display.set(lg, `${county}${city}${ward}`);
    row.set(lg, { county, city, ward });
    const variants = new Map<string, boolean>(); // 字面 -> wardOnly
    variants.set(`${county}${city}${ward}`, false);
    variants.set(`${city}${ward}`, false);
    if (city) variants.set(city, false);
    if (ward) variants.set(ward, true);
    for (const [v, wardOnly] of variants) {
      if (!v) continue;
      if (!byVariant.has(v)) byVariant.set(v, []);
      byVariant.get(v)?.push({ lg, wardOnly });
    }
  }
  const entries: CityIndexEntry[] = [...byVariant.entries()].map(([v, uses]) => ({
    ks: foldAddressStrict(v),
    kf: foldAddressFull(foldAddressStrict(v)),
    uses,
  }));
  cityIndexCache = { entries, display, row };
  return cityIndexCache;
}

// ---- 都道府県マッチング ----

interface PrefKey {
  code: string;
  name: string;
  ks: string;
  kf: string;
  shortS: string | null; // 都/府/県を除いた短縮形（北海道はなし）
  shortF: string | null;
}

let prefKeysCache: PrefKey[] | null = null;

function prefKeys(): PrefKey[] {
  if (prefKeysCache) return prefKeysCache;
  prefKeysCache = PREFECTURES.map(([code, name]) => {
    const short = name === "北海道" ? null : name.slice(0, -1);
    return {
      code,
      name,
      ks: foldAddressStrict(name),
      kf: foldAddressFull(foldAddressStrict(name)),
      shortS: short ? foldAddressStrict(short) : null,
      shortF: short ? foldAddressFull(foldAddressStrict(short)) : null,
    };
  });
  return prefKeysCache;
}

// ---- パス内部状態 ----

type PrefHow = "exact" | "short" | "inferred";

interface PassOutcome {
  level: MatchLevel;
  pref: ResolvedPref | null;
  prefHow: PrefHow | null;
  city: ResolvedCity | null;
  cityMaster: CityMaster | null;
  ambiguousCities: { lg_code: string; name: string }[] | null;
  /** フィクスチャ非収録等で市区町村マスターが引けなかった（town解決不能） */
  noTownCoverage: boolean;
  town: ResolvedTown | null;
  townOazaFold: string | null;
  chomeUnresolved: boolean;
  townIdAmbiguous: boolean;
  skipped: string | null;
  residual: string;
}

function cityKey(e: CityIndexEntry, mode: ParsePass): string {
  return mode === "strict" ? e.ks : e.kf;
}

function matchCityPrefix(
  input: string,
  prefCode: string | null,
  mode: ParsePass,
): { lgs: string[]; consumed: number } | null {
  const idx = buildCityIndex();
  let bestLen = 0;
  let bestLgs: string[] = [];
  for (const e of idx.entries) {
    const k = cityKey(e, mode);
    if (k.length === 0 || k.length < bestLen || !input.startsWith(k)) continue;
    // 全国推定（prefCodeなし）では政令市区名の重複（中央区等）も含めて曖昧性を検出する
    const uses = prefCode ? e.uses.filter((u) => u.lg.startsWith(prefCode)) : e.uses;
    if (uses.length === 0) continue;
    if (k.length > bestLen) {
      bestLen = k.length;
      bestLgs = uses.map((u) => u.lg);
    } else {
      bestLgs.push(...uses.map((u) => u.lg));
    }
  }
  if (bestLen === 0) return null;
  return { lgs: [...new Set(bestLgs)], consumed: bestLen };
}

function toResolvedCity(lg: string): ResolvedCity {
  const idx = buildCityIndex();
  const r = idx.row.get(lg);
  return {
    lg_code: lg,
    name: idx.display.get(lg) ?? lg,
    county: r?.county || null,
    ward: r?.ward || null,
  };
}

// ---- 町字マッチング ----

interface TownGroup {
  raw: string;
  kana: string;
  plain: TownTuple[];
  chome: Map<number, TownTuple>;
}

/** skip-scan（通り名等の読み飛ばし）で許す最小キー長（1文字大字の誤ヒット防止） */
const MIN_SKIP_KEY_LEN = 2;

function buildTownGroups(cm: CityMaster, mode: ParsePass): Map<string, TownGroup> {
  const fold = (s: string) =>
    mode === "strict" ? foldAddressStrict(s) : foldAddressFull(foldAddressStrict(s));
  const groups = new Map<string, TownGroup>();
  const register = (key: string, t: TownTuple) => {
    if (!key) return;
    let g = groups.get(key);
    if (!g) {
      g = { raw: t[2], kana: t[5], plain: [], chome: new Map() };
      groups.set(key, g);
    }
    if (t[3] > 0) {
      if (!g.chome.has(t[3])) g.chome.set(t[3], t);
    } else {
      g.plain.push(t);
    }
  };
  for (const t of cm.towns) {
    const key = fold(t[2]);
    register(key, t);
    // 「大字/字」の有無ゆれはfullパスのみ吸収（strictは表記同一性を保つ）
    if (mode === "normalized") {
      const m = t[2].match(/^(大字|字)(.+)$/);
      if (m?.[2]) register(fold(m[2]), t);
    }
  }
  return groups;
}

const CHOME_RE = /^([0-9]{1,3}|[〇一二三四五六七八九十]{1,4})(丁目)?(-)?/;

interface TownMatch {
  entry: TownTuple | null;
  group: TownGroup;
  oazaFold: string;
  skipped: string | null;
  residual: string;
  chomeUnresolved: boolean;
  idAmbiguous: boolean;
}

function matchTown(input: string, cm: CityMaster, mode: ParsePass): TownMatch | null {
  const groups = buildTownGroups(cm, mode);
  const keys = [...groups.keys()].sort((a, b) => b.length - a.length);

  const findPrefix = (s: string, offset: number): { key: string; at: number } | null => {
    for (const k of keys) {
      if (s.startsWith(k)) return { key: k, at: offset };
    }
    return null;
  };
  // 1) 先頭一致（入力側の「大字/字」前置きゆれはfullパスのみ許容）
  let hit = findPrefix(input, 0);
  if (!hit && mode === "normalized") {
    const m = input.match(/^(大字|字)/);
    if (m) hit = findPrefix(input.slice(m[0].length), m[0].length);
  }
  // 2) skip-scan（京都の通り名等: 町字が入力の途中に現れる場合）
  let skipped: string | null = null;
  if (!hit) {
    let best: { key: string; at: number } | null = null;
    for (const k of keys) {
      if (k.length < MIN_SKIP_KEY_LEN) continue;
      const at = input.indexOf(k);
      if (at <= 0) continue;
      if (!best || at < best.at || (at === best.at && k.length > best.key.length)) {
        best = { key: k, at };
      }
    }
    if (best) {
      hit = best;
      skipped = input.slice(0, best.at);
    }
  }
  if (!hit) return null;

  const g = groups.get(hit.key) as TownGroup;
  let rest = input.slice(hit.at + hit.key.length);

  let entry: TownTuple | null = null;
  let chomeUnresolved = false;
  let idAmbiguous = false;
  if (g.chome.size > 0) {
    const m = rest.match(CHOME_RE);
    const numText = m?.[1];
    const n =
      numText === undefined
        ? null
        : /^[0-9]+$/.test(numText)
          ? Number(numText)
          : kanjiNumToInt(numText);
    if (m && n !== null && g.chome.has(n)) {
      entry = g.chome.get(n) ?? null;
      rest = rest.slice(m[0].length);
    } else if (g.plain.length > 0) {
      entry = g.plain[0] ?? null;
      idAmbiguous = g.plain.length > 1;
    } else {
      chomeUnresolved = true;
    }
  } else {
    entry = g.plain[0] ?? null;
    idAmbiguous = g.plain.length > 1;
  }
  const residual = rest.replace(/^[-、,]/, "");
  return {
    entry,
    group: g,
    oazaFold: hit.key,
    skipped,
    residual,
    chomeUnresolved,
    idAmbiguous,
  };
}

// ---- 1パスの解析 ----

async function runPass(
  input: string,
  mode: ParsePass,
  master: AddressMaster,
): Promise<PassOutcome> {
  const out: PassOutcome = {
    level: "none",
    pref: null,
    prefHow: null,
    city: null,
    cityMaster: null,
    ambiguousCities: null,
    noTownCoverage: false,
    town: null,
    townOazaFold: null,
    chomeUnresolved: false,
    townIdAmbiguous: false,
    skipped: null,
    residual: input,
  };
  let rest = input;

  // 都道府県: 正式名 → （市区町村推定より後で）短縮形
  const pk = prefKeys();
  for (const p of pk) {
    const k = mode === "strict" ? p.ks : p.kf;
    if (rest.startsWith(k)) {
      out.pref = { code: p.code, name: p.name };
      out.prefHow = "exact";
      rest = rest.slice(k.length);
      break;
    }
  }
  if (!out.pref) {
    // 市区町村名からの都道府県推定（全国一意のときのみ。曖昧なら候補提示）
    const m = matchCityPrefix(rest, null, mode);
    if (m) {
      if (m.lgs.length === 1) {
        const lg = m.lgs[0] as string;
        const p = pk.find((x) => x.code === lg.slice(0, 2));
        out.pref = p ? { code: p.code, name: p.name } : null;
        out.prefHow = "inferred";
        out.city = toResolvedCity(lg);
        rest = rest.slice(m.consumed);
      } else {
        out.ambiguousCities = m.lgs.map((lg) => ({
          lg_code: lg,
          name: toResolvedCity(lg).name,
        }));
        out.residual = rest;
        return out;
      }
    } else {
      // 短縮形（東京/神奈川等）＋市区町村が続く場合のみ採用（誤消費防止）
      for (const p of pk) {
        const k = mode === "strict" ? p.shortS : p.shortF;
        if (!k || !rest.startsWith(k)) continue;
        const after = rest.slice(k.length);
        const cm = matchCityPrefix(after, p.code, mode);
        if (cm) {
          out.pref = { code: p.code, name: p.name };
          out.prefHow = "short";
          rest = after;
          break;
        }
      }
      if (!out.pref) {
        out.residual = rest;
        return out;
      }
    }
  }
  out.level = "prefecture";

  // 市区町村（都道府県内で最長一致）
  if (!out.city) {
    const m = matchCityPrefix(rest, out.pref?.code ?? null, mode);
    if (!m) {
      out.residual = rest;
      return out;
    }
    if (m.lgs.length > 1) {
      out.ambiguousCities = m.lgs.map((lg) => ({
        lg_code: lg,
        name: toResolvedCity(lg).name,
      }));
      out.residual = rest;
      return out;
    }
    out.city = toResolvedCity(m.lgs[0] as string);
    rest = rest.slice(m.consumed);
  }
  out.level = "city";

  // 町字（市区町村マスターから）
  const cm = await master.getCityMaster(out.city.lg_code);
  if (!cm) {
    out.noTownCoverage = true;
    out.residual = rest;
    return out;
  }
  out.cityMaster = cm;
  const tm = matchTown(rest, cm, mode);
  if (!tm) {
    out.residual = rest;
    return out;
  }
  out.skipped = tm.skipped;
  out.residual = tm.residual;
  out.townOazaFold = tm.oazaFold;
  out.chomeUnresolved = tm.chomeUnresolved;
  out.townIdAmbiguous = tm.idAmbiguous;
  if (tm.entry) {
    out.town = {
      machiaza_id: tm.idAmbiguous ? null : tm.entry[0],
      name: `${tm.entry[2]}${tm.entry[4]}`,
      kana: tm.entry[5] || null,
    };
    out.level = "town";
  }
  return out;
}

// ---- 郵便番号照合 ----

interface ZipCleaned {
  kind: "default" | "banchi" | "town";
  name: string;
}

function cleanZipTown(raw: string): ZipCleaned {
  if (raw === "以下に掲載がない場合") return { kind: "default", name: "" };
  const banchi = raw.match(/^(.*)の次に番地がくる場合$/);
  if (banchi) return { kind: "banchi", name: banchi[1] ?? "" };
  const name = raw.replace(/（.*?）/g, "");
  if (name === "" || name === "一円") return { kind: "default", name: "" };
  return { kind: "town", name };
}

async function checkPostal(
  zip: string | null,
  outcome: PassOutcome,
  mode: ParsePass,
  master: AddressMaster,
): Promise<PostalCheck> {
  const fold = (s: string) =>
    mode === "strict" ? foldAddressStrict(s) : foldAddressFull(foldAddressStrict(s));
  const cm = outcome.cityMaster;
  const oaza = outcome.townOazaFold;

  // 解決地点に対応する郵便番号（expected）
  let expected: string[] = [];
  if (cm && oaza) {
    const exact = new Set<string>();
    const defaults = new Set<string>();
    for (const [z, rawTown] of cm.zips) {
      const c = cleanZipTown(rawTown);
      if (c.kind === "default") {
        defaults.add(z);
        continue;
      }
      if (fold(c.name) === oaza) exact.add(z);
    }
    expected = [...(exact.size > 0 ? exact : defaults)].sort().map(formatZip);
  }

  if (!zip) {
    return { status: "not_in_input", input: null, expected };
  }
  const zipDisp = formatZip(zip);
  if (!cm) {
    // 市区町村まで解決できていない場合は照合不能（参考として逆引きのみ付す）
    const entries = await master.getZipEntries(zip);
    const refers = entries?.map(([lg, town]) => ({
      lg_code: lg,
      name: `${buildCityIndex().display.get(lg) ?? lg}${cleanZipTown(town).name}`,
    }));
    return {
      status: "not_verified",
      input: zipDisp,
      expected,
      ...(refers ? { refers_to: refers } : {}),
    };
  }

  const inCity: ZipCleaned[] = [];
  let cityHit = false;
  let townHit = false;
  for (const [z, rawTown] of cm.zips) {
    if (z !== zip) continue;
    cityHit = true;
    const c = cleanZipTown(rawTown);
    inCity.push(c);
    if (oaza) {
      const fn = fold(c.name);
      if (
        c.kind === "default" ||
        ((c.kind === "town" || c.kind === "banchi") && (fn === oaza || fn.startsWith(oaza)))
      ) {
        townHit = true;
      }
    }
  }

  if (oaza && townHit) {
    return { status: "match", input: zipDisp, expected };
  }
  if (cityHit) {
    if (!oaza) return { status: "city_match", input: zipDisp, expected };
    // 同一市区町村内の別町域 → 不一致として明示
    const refers = inCity
      .filter((c) => c.kind !== "default")
      .map((c) => ({
        lg_code: cm.lg,
        name: `${buildCityIndex().display.get(cm.lg) ?? cm.lg}${c.name}`,
      }));
    return {
      status: "mismatch",
      input: zipDisp,
      expected,
      ...(refers.length > 0 ? { refers_to: refers } : {}),
    };
  }
  // 市区町村外 → 全国逆引きで参照先を付す
  const entries = await master.getZipEntries(zip);
  if (!entries || entries.length === 0) {
    return { status: "unknown_zip", input: zipDisp, expected };
  }
  const refers = entries.map(([lg, town]) => ({
    lg_code: lg,
    name: `${buildCityIndex().display.get(lg) ?? lg}${cleanZipTown(town).name}`,
  }));
  return { status: "mismatch", input: zipDisp, expected, refers_to: refers };
}

// ---- 確度（D-029） ----

function scoreOutcome(outcome: PassOutcome, pass: ParsePass, postal: PostalCheck): number {
  let base: number;
  switch (outcome.level) {
    case "town":
      base = pass === "strict" ? 1.0 : 0.95;
      break;
    case "city":
      base = pass === "strict" ? 0.65 : 0.6;
      if (outcome.chomeUnresolved || outcome.townOazaFold) base += 0.05; // 大字までの手掛かりあり
      break;
    case "prefecture":
      base = 0.35;
      break;
    default:
      base = 0.1;
  }
  if (outcome.skipped) base -= 0.1;
  if (outcome.prefHow === "inferred" || outcome.prefHow === "short") base -= 0.02;
  if (outcome.townIdAmbiguous) base -= 0.05;
  if (postal.status === "mismatch") base *= 0.85;
  return Math.round(Math.min(1, Math.max(0, base)) * 100) / 100;
}

function buildLabels(outcome: PassOutcome, pass: ParsePass, postal: PostalCheck): string[] {
  const labels: string[] = [];
  if (outcome.pref) {
    labels.push(
      outcome.prefHow === "exact"
        ? "pref:exact"
        : outcome.prefHow === "short"
          ? "pref:short_form"
          : "pref:inferred_from_city",
    );
  } else {
    labels.push("pref:unresolved");
  }
  if (outcome.city) labels.push("city:exact");
  else if (outcome.ambiguousCities) labels.push("city:ambiguous");
  else labels.push("city:unresolved");
  if (outcome.noTownCoverage) labels.push("town:no_master_coverage");
  else if (outcome.town) {
    labels.push(pass === "strict" ? "town:exact" : "town:normalized");
    if (outcome.skipped) labels.push("town:matched_after_skip");
    if (outcome.townIdAmbiguous) labels.push("town:name_ambiguous_in_city");
  } else if (outcome.chomeUnresolved) {
    labels.push("town:oaza_matched_chome_unresolved");
  } else {
    labels.push("town:unresolved");
  }
  labels.push(`zip:${postal.status}`);
  return labels;
}

// ---- エントリポイント ----

const LEVEL_RANK: Record<MatchLevel, number> = { town: 3, city: 2, prefecture: 1, none: 0 };

export async function parseJpAddress(
  rawInput: string,
  postalParam: string | null,
  master: AddressMaster,
): Promise<AddressParseResult> {
  const extracted = extractPostalCode(rawInput);
  const zip = postalParam ? postalParam.replace(/-/g, "") : extracted.zip;
  const strictS = foldAddressStrict(extracted.rest);
  const fullS = foldAddressFull(strictS);

  const strictOut = await runPass(strictS, "strict", master);
  let best = strictOut;
  let pass: ParsePass = "strict";
  if (strictOut.level !== "town") {
    const fullOut = await runPass(fullS, "normalized", master);
    if (LEVEL_RANK[fullOut.level] > LEVEL_RANK[strictOut.level]) {
      best = fullOut;
      pass = "normalized";
    }
  }

  const postal = await checkPostal(zip, best, pass, master);
  const labels = buildLabels(best, pass, postal);
  const confidence = scoreOutcome(best, pass, postal);

  return {
    input: rawInput,
    normalized: strictS,
    resolved: { prefecture: best.pref, city: best.city, town: best.town },
    residual: best.residual,
    skipped: best.skipped,
    ...(best.ambiguousCities ? { ambiguous_cities: best.ambiguousCities } : {}),
    postal,
    confidence,
    match: { level: best.level, pass, labels },
  };
}
