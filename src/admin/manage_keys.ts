// 運営者向けキー管理のコア操作（発行・無効化・棚卸し・週次KPI）。D-038。
// この層は公開API・MCPには一切露出しない（呼び出し元は運営専用CLI = scripts/admin-keys.mjs のみ）。
// 正しさはvitestで担保し、CLIは本層と同一のD1操作を getPlatformProxy 経由で実行する薄いラッパとする。
import { type IssuedKey, issueApiKey, TIER_LIMITS } from "../auth/keys";
import { countActiveKeys, previousJstWeek } from "../auth/usage";

/** 棚卸し表示用の1行（ハッシュ・平文は一切含めない） */
export interface KeyListing {
  id: string;
  tier: string;
  /** 利用者識別メモ */
  label: string | null;
  created_at: string;
  disabled: boolean;
  disabled_at: string | null;
}

export interface DisableResult {
  found: boolean;
  alreadyDisabled: boolean;
  disabled_at: string | null;
}

export interface WeeklyActiveReport {
  weekStart: string;
  weekEnd: string;
  activeKeys: number;
}

/** キー発行（既定ティア=free＝100req/日。未知ティアは拒否して安全側で止める） */
export async function issueKey(
  db: D1Database,
  opts: { tier?: string; note?: string; now?: Date } = {},
): Promise<IssuedKey> {
  const tier = opts.tier ?? "free";
  if (!(tier in TIER_LIMITS)) {
    throw new Error(`未知のティアです: ${tier}（既知: ${Object.keys(TIER_LIMITS).join(", ")}）`);
  }
  return issueApiKey(db, { tier, label: opts.note, now: opts.now });
}

/** キーの即時無効化（無効化済みキーは以後の認証で拒否される＝middlewareのdisabled判定） */
export async function disableKey(
  db: D1Database,
  id: string,
  now: Date = new Date(),
): Promise<DisableResult> {
  const row = await db
    .prepare("SELECT disabled, disabled_at FROM api_keys WHERE id = ?")
    .bind(id)
    .first<{ disabled: number; disabled_at: string | null }>();
  if (!row) return { found: false, alreadyDisabled: false, disabled_at: null };
  if (row.disabled !== 0) {
    return { found: true, alreadyDisabled: true, disabled_at: row.disabled_at };
  }
  const disabledAt = now.toISOString();
  await db
    .prepare("UPDATE api_keys SET disabled = 1, disabled_at = ? WHERE id = ?")
    .bind(disabledAt, id)
    .run();
  return { found: true, alreadyDisabled: false, disabled_at: disabledAt };
}

/** キー棚卸し（発行日昇順。ハッシュ・平文は返さない） */
export async function listKeys(db: D1Database): Promise<KeyListing[]> {
  const { results } = await db
    .prepare(
      "SELECT id, tier, label, created_at, disabled, disabled_at FROM api_keys ORDER BY created_at, id",
    )
    .all<{
      id: string;
      tier: string;
      label: string | null;
      created_at: string;
      disabled: number;
      disabled_at: string | null;
    }>();
  return results.map((r) => ({
    id: r.id,
    tier: r.tier,
    label: r.label,
    created_at: r.created_at,
    disabled: r.disabled !== 0,
    disabled_at: r.disabled_at,
  }));
}

/** 週次アクティブキー数の実集計（daily_usageから前週=JST月〜日のDISTINCTキー数を算出。読み取りのみ） */
export async function weeklyActiveKeysReport(
  db: D1Database,
  nowMs: number,
): Promise<WeeklyActiveReport> {
  const { weekStart, weekEnd } = previousJstWeek(nowMs);
  const activeKeys = await countActiveKeys(db, weekStart, weekEnd);
  return { weekStart, weekEnd, activeKeys };
}
