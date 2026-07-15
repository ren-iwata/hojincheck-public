// キー管理CLIの本番D1（remote）経路のSQL組み立てと結果パース（T-213）。
// remote は `wrangler d1 execute DB --env production --remote --json --command <sql>` をラップするため
// バインド変数が使えない。SQL文字列リテラルの引用は本モジュールに集約し、識別子は形式検証で拒否する。
// CLI = scripts/admin-keys.mjs が同一契約を再現する（相互参照。契約の検証は本モジュールのテストで担保）。

// 制御文字（C0・DEL）。SQL化前に混入を拒否する（安全側）
const CONTROL_RE = new RegExp("[\\u0000-\\u001f\\u007f]");

/** SQL文字列リテラル化（シングルクオート二重化）。制御文字は安全側で拒否する */
export function sqlQuote(value: string): string {
  if (CONTROL_RE.test(value)) {
    throw new Error("制御文字を含む値はSQL化できません");
  }
  return `'${value.replace(/'/g, "''")}'`;
}

/** キーIDの形式（key_+8バイトhex）。remote disable は形式不一致を実行前に拒否する */
export function isValidKeyId(id: string): boolean {
  return /^key_[0-9a-f]{16}$/.test(id);
}

export interface IssueSqlParams {
  id: string;
  keyHash: string;
  tier: string;
  note: string | null;
  createdAt: string;
}

export function buildIssueSql(p: IssueSqlParams): string {
  const label = p.note === null ? "NULL" : sqlQuote(p.note);
  return `INSERT INTO api_keys (id, key_hash, tier, label, created_at) VALUES (${sqlQuote(p.id)}, ${sqlQuote(p.keyHash)}, ${sqlQuote(p.tier)}, ${label}, ${sqlQuote(p.createdAt)})`;
}

export function buildDisableCheckSql(id: string): string {
  return `SELECT disabled, disabled_at FROM api_keys WHERE id = ${sqlQuote(id)}`;
}

export function buildDisableUpdateSql(id: string, disabledAt: string): string {
  return `UPDATE api_keys SET disabled = 1, disabled_at = ${sqlQuote(disabledAt)} WHERE id = ${sqlQuote(id)}`;
}

export function buildListSql(): string {
  return "SELECT id, tier, label, created_at, disabled, disabled_at FROM api_keys ORDER BY created_at, id";
}

export function buildKpiSql(weekStart: string, weekEnd: string): string {
  return `SELECT COUNT(DISTINCT key_id) AS n FROM daily_usage WHERE date >= ${sqlQuote(weekStart)} AND date <= ${sqlQuote(weekEnd)}`;
}

/**
 * `wrangler d1 execute --json` の標準出力をパースし、最初のステートメントの results を返す。
 * 期待形: `[{ "results": [...], "success": true, ... }]`。形が異なる・successでない場合は失敗として投げる。
 */
export function parseD1ExecuteJson(stdout: string): Record<string, unknown>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error("wrangler d1 execute のJSON出力を解釈できません");
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("wrangler d1 execute の出力が想定形（非空配列）ではありません");
  }
  const first = parsed[0] as { results?: unknown; success?: unknown };
  if (first.success !== true || !Array.isArray(first.results)) {
    throw new Error("wrangler d1 execute が成功応答を返しませんでした");
  }
  return first.results as Record<string, unknown>[];
}
