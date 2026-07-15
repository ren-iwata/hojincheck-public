// wrangler CLI 実行時に読み込むローカル環境ファイル（.cloudflare.env）のパーサと読込サマリ。
// 目的（T-206）: Cloudflare認証をAPIトークン方式で扱う際、git管理外ファイルから
// CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID を環境変数として読み込む。
// **トークン値は決して出力に含めない**（サマリは変数名のみ）。node側ローダ scripts/wrangler-env.mjs が
// 同一契約を再現する（相互参照。契約の検証は本モジュールの純関数側テストで担保）。

export interface EnvFileEntry {
  key: string;
  value: string;
}

// 環境変数名として許容する形（英字/アンダースコア始まり）。安全側で厳格に判定する
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * dotenv風の内容をパースする。#で始まる行と空行は無視。`export ` 接頭辞と前後クオートを許容。
 * 値中の `=` は保持する（最初の `=` でのみ分割）。無効な行は黙って捨てる（安全側・落とさない）。
 */
export function parseEnvFile(content: string): EnvFileEntry[] {
  const out: EnvFileEntry[] = [];
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const body = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
    const eq = body.indexOf("=");
    if (eq <= 0) continue;
    const key = body.slice(0, eq).trim();
    if (!KEY_RE.test(key)) continue;
    let value = body.slice(eq + 1).trim();
    const quoted =
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")));
    if (quoted) value = value.slice(1, -1);
    out.push({ key, value });
  }
  return out;
}

/**
 * 読込結果のサマリ（**変数名のみ**・値は絶対に含めない）。標準エラー出力・ログ用。
 * この関数へは変数名の配列のみを渡す契約とする（値を渡さないことで漏洩面を持たせない）。
 */
export function loadedSummary(keys: string[]): string {
  return keys.length === 0
    ? "環境ファイル: 読込対象なし（環境変数で認証）"
    : `環境ファイル: ${keys.length}件を読込（${keys.join(", ")}）`;
}
