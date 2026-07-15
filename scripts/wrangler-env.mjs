// wrangler をローカル認証情報付きで実行するラッパ（T-206）。
// Cloudflare認証はAPIトークン方式（wrangler login 非採用・開発事業部裁定2026-07-14=D-043）。
// git管理外の .cloudflare.env（CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID）を process.env へ読み込み、
// 残りの引数を wrangler へ委譲する。
// **トークン値は標準出力・ログに出さない**（読込は「変数名のみ」を表示。値は表示しない）。
// パース契約は src/ops/env_file.ts と同一（相互参照。契約の検証は同モジュールの純関数テスト）。
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = join(ROOT, ".cloudflare.env");
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

// src/ops/env_file.ts parseEnvFile と同一契約（node側再現）
function parseEnvFile(content) {
  const out = [];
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

function loadEnvFile() {
  const loaded = [];
  if (!existsSync(ENV_FILE)) return loaded;
  for (const { key, value } of parseEnvFile(readFileSync(ENV_FILE, "utf8"))) {
    // 既存の process.env（CI・シェルでの明示指定）は上書きしない＝明示指定を優先
    if (process.env[key] === undefined || process.env[key] === "") {
      process.env[key] = value;
      loaded.push(key); // ← 変数名のみ。値は決して積まない
    }
  }
  return loaded;
}

function main() {
  const loaded = loadEnvFile();
  // 変数名のみ表示（値は出さない）。stderrに出すのでwranglerのstdout（JSON等）を汚さない
  console.error(
    loaded.length
      ? `[wrangler-env] 読込: ${loaded.join(", ")}`
      : "[wrangler-env] .cloudflare.env なし（環境変数で認証する場合はそのまま続行）",
  );
  if (!process.env.CLOUDFLARE_API_TOKEN) {
    console.error(
      "[wrangler-env] 警告: CLOUDFLARE_API_TOKEN 未設定。.cloudflare.env を用意するか環境変数で指定してください（雛形=.cloudflare.env.example）。",
    );
  }
  const args = process.argv.slice(2);
  const child = spawn("npx", ["wrangler", ...args], {
    stdio: "inherit",
    env: process.env,
    shell: process.platform === "win32",
  });
  child.on("exit", (code) => process.exit(code ?? 0));
  child.on("error", (e) => {
    console.error(`[wrangler-env] 実行失敗: ${e.message}`);
    process.exit(1);
  });
}

main();
