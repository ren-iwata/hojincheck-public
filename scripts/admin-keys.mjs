// 運営者向けAPIキー管理CLI（発行 / 無効化 / 棚卸し / 週次KPI）。T-105・D-038／remote対応=T-213。
// 公開API・MCPには一切露出しない運営専用手段。D1への経路は2つ:
//  - 既定（ローカル）: wrangler getPlatformProxy 経由＝.wrangler/state のD1。
//    事前に `npx wrangler d1 migrations apply DB --local` が必要。
//  - --remote（本番）: `wrangler d1 execute DB --env production --remote --json` をラップし本番D1を直接操作。
//    認証は .cloudflare.env（scripts/wrangler-env.mjs 経由で読込・トークン値は出力しない）。
//    バインド変数が使えないためSQLリテラル引用は src/admin/remote_sql.ts と同一契約（テストで担保）。
// キー形式・ハッシュは src/auth/keys.ts と同一契約: id=`key_`+8バイトhex / 平文=`hjc_live_`+16バイトhex /
// 保存はSHA-256hexのみ（平文は発行時に一度だけ表示）。棚卸しSQLは src/admin/manage_keys.ts と一致させる。
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getPlatformProxy } from "wrangler";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const KEY_PREFIX = "hjc_live_";
const KNOWN_TIERS = ["free"]; // TIER_LIMITS のキーと一致させる（未知ティアは拒否）
const hashKey = (pt) => createHash("sha256").update(pt).digest("hex");
const tokenHex = (bytes) => randomBytes(bytes).toString("hex");

const JST_OFFSET_MS = 9 * 3600_000;
const DAY_MS = 86400_000;
// src/auth/usage.ts previousJstWeek と同一
function previousJstWeek(nowMs) {
  const jstDays = Math.floor((nowMs + JST_OFFSET_MS) / DAY_MS);
  const dow = (jstDays + 4) % 7;
  const mondayOffset = dow === 0 ? 6 : dow - 1;
  const prevMonday = jstDays - mondayOffset - 7;
  const fmt = (d) => new Date(d * DAY_MS).toISOString().slice(0, 10);
  return { weekStart: fmt(prevMonday), weekEnd: fmt(prevMonday + 6) };
}

function parseFlags(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) flags[key] = true;
      else {
        flags[key] = next;
        i++;
      }
    } else positional.push(a);
  }
  return { flags, positional };
}

function usage() {
  console.log(`使い方: npm run keys -- <サブコマンド> [--remote]

  issue   [--tier free] [--note "利用者メモ"]   キーを発行し平文を一度だけ表示
  disable <keyId>                              キーを即時無効化（以後の認証を拒否）
  list                                         棚卸し（ハッシュ・平文は表示しない）
  kpi                                          前週（JST月〜日）のアクティブキー数

  --remote  本番D1（env=production）に対して実行（既定はローカル .wrangler/state のD1）。
            認証は .cloudflare.env の CLOUDFLARE_API_TOKEN（雛形=.cloudflare.env.example）。

事前準備（ローカルD1のみ）: npx wrangler d1 migrations apply DB --local`);
}

// ---- remote経路（T-213）: wrangler d1 execute ラップ。SQL組み立ては src/admin/remote_sql.ts と同一契約 ----

// src/admin/remote_sql.ts sqlQuote と同一契約
function sqlQuote(value) {
  if (new RegExp("[\\u0000-\\u001f\\u007f]").test(value))
    throw new Error("制御文字を含む値はSQL化できません");
  return `'${value.replace(/'/g, "''")}'`;
}

// src/admin/remote_sql.ts isValidKeyId と同一契約
const isValidKeyId = (id) => /^key_[0-9a-f]{16}$/.test(id);

// src/admin/remote_sql.ts parseD1ExecuteJson と同一契約
function parseD1ExecuteJson(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error("wrangler d1 execute のJSON出力を解釈できません");
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("wrangler d1 execute の出力が想定形（非空配列）ではありません");
  }
  const first = parsed[0];
  if (first.success !== true || !Array.isArray(first.results)) {
    throw new Error("wrangler d1 execute が成功応答を返しませんでした");
  }
  return first.results;
}

/** 本番D1へSQLを1文実行し results を返す（.cloudflare.env 読込は wrangler-env.mjs に委譲） */
function execRemoteSql(sql) {
  const res = spawnSync(
    process.execPath,
    [
      join(ROOT, "scripts", "wrangler-env.mjs"),
      "d1",
      "execute",
      "DB",
      "--env",
      "production",
      "--remote",
      "--json",
      "--command",
      sql,
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  if (res.error) throw res.error;
  if (res.status !== 0) {
    // stderr には認証・接続エラー等が出る（トークン値は含まれない契約=wrangler-env.mjs）
    if (res.stderr) process.stderr.write(res.stderr);
    throw new Error(`wrangler d1 execute が失敗しました（exit ${res.status}）`);
  }
  return parseD1ExecuteJson(res.stdout);
}

/** remote版サブコマンド実行（ローカル版と同一の表示契約） */
function runRemote(sub, flags, positional) {
  if (sub === "issue") {
    const tier = typeof flags.tier === "string" ? flags.tier : "free";
    if (!KNOWN_TIERS.includes(tier)) throw new Error(`未知のティア: ${tier}`);
    const note = typeof flags.note === "string" ? flags.note : null;
    const id = `key_${tokenHex(8)}`;
    const plaintext = `${KEY_PREFIX}${tokenHex(16)}`;
    const createdAt = new Date().toISOString();
    const label = note === null ? "NULL" : sqlQuote(note);
    execRemoteSql(
      `INSERT INTO api_keys (id, key_hash, tier, label, created_at) VALUES (${sqlQuote(id)}, ${sqlQuote(hashKey(plaintext))}, ${sqlQuote(tier)}, ${label}, ${sqlQuote(createdAt)})`,
    );
    console.log(`発行しました（本番D1。この平文は再表示されません。安全に保管してください）:`);
    console.log(`  id     : ${id}`);
    console.log(`  tier   : ${tier}`);
    console.log(`  note   : ${note ?? "(なし)"}`);
    console.log(`  key    : ${plaintext}`);
  } else if (sub === "disable") {
    const id = positional[0];
    if (!id) throw new Error("keyId を指定してください: npm run keys -- disable <keyId> --remote");
    if (!isValidKeyId(id)) throw new Error(`keyIdの形式が不正です: ${id}`);
    const rows = execRemoteSql(
      `SELECT disabled, disabled_at FROM api_keys WHERE id = ${sqlQuote(id)}`,
    );
    if (!rows.length) {
      console.log(`見つかりません: ${id}`);
    } else if (rows[0].disabled) {
      console.log(`既に無効化済み: ${id}`);
    } else {
      execRemoteSql(
        `UPDATE api_keys SET disabled = 1, disabled_at = ${sqlQuote(new Date().toISOString())} WHERE id = ${sqlQuote(id)}`,
      );
      console.log(`無効化しました: ${id}`);
    }
  } else if (sub === "list") {
    const results = execRemoteSql(
      "SELECT id, tier, label, created_at, disabled, disabled_at FROM api_keys ORDER BY created_at, id",
    );
    if (!results.length) {
      console.log("(キーはありません)");
    } else {
      for (const r of results) {
        const state = r.disabled ? `無効(${r.disabled_at ?? "?"})` : "有効";
        console.log(`${r.id}\t${r.tier}\t${state}\t発行:${r.created_at}\tnote:${r.label ?? "-"}`);
      }
      console.log(`計 ${results.length} 件`);
    }
  } else if (sub === "kpi") {
    const { weekStart, weekEnd } = previousJstWeek(Date.now());
    const rows = execRemoteSql(
      `SELECT COUNT(DISTINCT key_id) AS n FROM daily_usage WHERE date >= ${sqlQuote(weekStart)} AND date <= ${sqlQuote(weekEnd)}`,
    );
    console.log(`前週(${weekStart}〜${weekEnd}) アクティブキー数: ${rows[0]?.n ?? 0}`);
  } else {
    usage();
    process.exitCode = 1;
  }
}

async function main() {
  const [sub, ...rest] = process.argv.slice(2);
  if (!sub || sub === "help" || sub === "--help") {
    usage();
    return;
  }
  const { flags, positional } = parseFlags(rest);

  // remote（本番D1）: getPlatformProxy はローカル限定のため wrangler d1 execute ラップで実行
  if (flags.remote === true) {
    try {
      runRemote(sub, flags, positional);
    } catch (e) {
      console.error(`エラー: ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
    }
    return;
  }

  const proxy = await getPlatformProxy();
  const db = proxy.env.DB;
  try {
    if (sub === "issue") {
      const tier = typeof flags.tier === "string" ? flags.tier : "free";
      if (!KNOWN_TIERS.includes(tier)) throw new Error(`未知のティア: ${tier}`);
      const note = typeof flags.note === "string" ? flags.note : null;
      const id = `key_${tokenHex(8)}`;
      const plaintext = `${KEY_PREFIX}${tokenHex(16)}`;
      const createdAt = new Date().toISOString();
      await db
        .prepare(
          "INSERT INTO api_keys (id, key_hash, tier, label, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(id, hashKey(plaintext), tier, note, createdAt)
        .run();
      console.log(`発行しました（この平文は再表示されません。安全に保管してください）:`);
      console.log(`  id     : ${id}`);
      console.log(`  tier   : ${tier}`);
      console.log(`  note   : ${note ?? "(なし)"}`);
      console.log(`  key    : ${plaintext}`);
    } else if (sub === "disable") {
      const id = positional[0];
      if (!id) throw new Error("keyId を指定してください: npm run keys -- disable <keyId>");
      const row = await db.prepare("SELECT disabled FROM api_keys WHERE id = ?").bind(id).first();
      if (!row) {
        console.log(`見つかりません: ${id}`);
      } else if (row.disabled) {
        console.log(`既に無効化済み: ${id}`);
      } else {
        await db
          .prepare("UPDATE api_keys SET disabled = 1, disabled_at = ? WHERE id = ?")
          .bind(new Date().toISOString(), id)
          .run();
        console.log(`無効化しました: ${id}`);
      }
    } else if (sub === "list") {
      const { results } = await db
        .prepare(
          "SELECT id, tier, label, created_at, disabled, disabled_at FROM api_keys ORDER BY created_at, id",
        )
        .all();
      if (!results.length) {
        console.log("(キーはありません)");
      } else {
        for (const r of results) {
          const state = r.disabled ? `無効(${r.disabled_at ?? "?"})` : "有効";
          console.log(`${r.id}\t${r.tier}\t${state}\t発行:${r.created_at}\tnote:${r.label ?? "-"}`);
        }
        console.log(`計 ${results.length} 件`);
      }
    } else if (sub === "kpi") {
      const { weekStart, weekEnd } = previousJstWeek(Date.now());
      const row = await db
        .prepare(
          "SELECT COUNT(DISTINCT key_id) AS n FROM daily_usage WHERE date >= ? AND date <= ?",
        )
        .bind(weekStart, weekEnd)
        .first();
      console.log(`前週(${weekStart}〜${weekEnd}) アクティブキー数: ${row?.n ?? 0}`);
    } else {
      usage();
      process.exitCode = 1;
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/no such table/i.test(msg)) {
      console.error(
        "D1にテーブルがありません。先に `npx wrangler d1 migrations apply DB --local` を実行してください。",
      );
    } else {
      console.error(`エラー: ${msg}`);
    }
    process.exitCode = 1;
  } finally {
    await proxy.dispose();
  }
}

await main();
