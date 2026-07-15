// Stripe秘密鍵の疎通確認（T-402）。無害・読み取り専用＝ GET /v1/balance のみ呼ぶ（作成・課金系APIは呼ばない）。
// 目的: CEOが .stripe.env へ投入したテスト/本番キーが有効かをローカルで確認できるようにする。
// **キー値は出力・ログに一切含めない**（表示はモード判定〈test/live〉と残高オブジェクトのみ）。
// .stripe.env の読込契約は src/ops/env_file.ts と同一（node側再現。scripts/wrangler-env.mjs と同型）。
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = join(ROOT, ".stripe.env");
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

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
  if (!existsSync(ENV_FILE)) return {};
  const map = {};
  for (const { key, value } of parseEnvFile(readFileSync(ENV_FILE, "utf8"))) {
    map[key] = value;
  }
  return map;
}

async function main() {
  const env = loadEnvFile();
  const key = env.STRIPE_SECRET_KEY;
  if (!key) {
    console.error(
      "[stripe-check] STRIPE_SECRET_KEY 未設定。.stripe.env を用意してください（雛形=.stripe.env.example）。",
    );
    process.exitCode = 1;
    return;
  }
  if (!/^sk_(test|live)_/.test(key)) {
    console.error(
      "[stripe-check] キー形式が不正です（sk_test_... または sk_live_... で始まる必要があります）。",
    );
    process.exitCode = 1;
    return;
  }
  console.error(
    `[stripe-check] モード判定: ${key.startsWith("sk_live_") ? "live" : "test"}（キー値は非表示）`,
  );

  let res;
  try {
    res = await fetch("https://api.stripe.com/v1/balance", {
      headers: { Authorization: `Bearer ${key}` },
    });
  } catch (e) {
    console.error(`[stripe-check] 通信失敗: ${e.message}`);
    process.exitCode = 1;
    return;
  }
  const body = await res.json();

  if (!res.ok) {
    console.error(
      `[stripe-check] 失敗: HTTP ${res.status} — ${body?.error?.message ?? "unknown error"}`,
    );
    process.exitCode = 1;
    return;
  }

  const fmt = (list) =>
    list && list.length ? list.map((b) => `${b.amount}${b.currency}`).join(", ") : "0";
  console.log(
    `[stripe-check] 疎通OK（${body.livemode ? "live" : "test"}モード）: available=${fmt(body.available)} pending=${fmt(body.pending)}`,
  );
}

main();
