// エントリポイント: REST（/v1/*）＋ MCP（/mcp・Streamable HTTP）＋ /health
import { StreamableHTTPTransport } from "@hono/mcp";
import { Hono } from "hono";
import { z } from "zod";
import { buildAgentCard } from "./a2a/agent_card";
import { handleA2ARpc } from "./a2a/server";
import { type AuthVariables, apiKeyAuth, authenticateRequest } from "./auth/middleware";
import { isSignupEnabled, selfSignup } from "./auth/signup";
import { SourceCache } from "./core/cache";
import { ERROR_STATUS, err, toErrEnvelope } from "./core/envelope";
import { TOOLS } from "./core/registry";
import { type Env, resolveEnvironment } from "./env";
import { mcpRequiresAuth } from "./mcp/method_gate";
import { buildMcpServer } from "./mcp/server";
import { activeSignupClosure, deferGuardWork, isHardened, trackAndDefend } from "./ops/guard";
import { loadGuardConfig } from "./ops/guard_config";
import { runScheduled } from "./ops/scheduled";
import { APP_NAME, APP_VERSION } from "./version";
import {
  docsIndexHtml,
  docsMarkdownEn,
  docsMarkdownJa,
  isDocsLang,
  landingHtml,
  llmsTxt,
} from "./web/docs_pages";
import { isLegalDoc, legalPageHtml } from "./web/legal_pages";
import { signupClosedPageHtml, signupPageHtml, signupSuspendedPageHtml } from "./web/signup_page";

// 自己申込ページの表示設定。法務3文書は確定済み（T-208改・完全委託）＝「準備中」表示は解除。
const LEGAL_PENDING = false;
// 問い合わせ窓口メール。実値は環境変数 SIGNUP_CONTACT_EMAIL（本番 vars で注入）。ソースには
// 個人アドレスを埋め込まず、未設定時は自ドメインの汎用アドレスへフォールバックする（機密監査）。
const DEFAULT_CONTACT_EMAIL = "contact@hojincheck.com";
function contactEmail(c: { env: Pick<Env, "SIGNUP_CONTACT_EMAIL"> }): string {
  const v = c.env.SIGNUP_CONTACT_EMAIL?.trim();
  return v && v.length > 0 ? v : DEFAULT_CONTACT_EMAIL;
}

export { RateLimiterDO } from "./auth/rate-limiter";

const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

// 利用者向けドキュメント（T-207・REQ-011）: llms.txt＋英日Markdown＋索引＋ランディング。全て認証不要。
// ベースURLはリクエストのオリジンから導出（独自ドメイン移行時も追随）。
app.get("/", (c) => c.html(landingHtml()));

app.get("/llms.txt", (c) => {
  const base = new URL(c.req.url).origin;
  return c.text(llmsTxt(base, contactEmail(c)));
});

app.get("/docs", (c) => c.html(docsIndexHtml()));

app.get("/docs/:lang", (c) => {
  const lang = c.req.param("lang");
  if (!isDocsLang(lang)) {
    return c.json(err("NOT_FOUND", "存在しないパスです", false), ERROR_STATUS.NOT_FOUND);
  }
  const base = new URL(c.req.url).origin;
  const md =
    lang === "en" ? docsMarkdownEn(base, contactEmail(c)) : docsMarkdownJa(base, contactEmail(c));
  return c.body(md, 200, { "Content-Type": "text/markdown; charset=utf-8" });
});

app.get("/health", (c) =>
  c.json({
    ok: true,
    name: APP_NAME,
    version: APP_VERSION,
    environment: resolveEnvironment(c.env),
    time: new Date().toISOString(),
  }),
);

// 公式MCPレジストリ（registry.modelcontextprotocol.io）のHTTPドメイン認証（T-304）。
// 名前空間の所有証明として Ed25519 公開鍵を配信する（公開値・認証不要）。
// 対応する秘密鍵は git 追跡外（.gitignore 参照）。鍵ローテーション時は本定数を更新して再デプロイ。
const MCP_REGISTRY_AUTH = "v=MCPv1; k=ed25519; p=hBHldFi9zWupJAiq4TXp7VvG61LklBa501KLr0KXgdg=\n";
app.get("/.well-known/mcp-registry-auth", (c) =>
  c.body(MCP_REGISTRY_AUTH, 200, { "Content-Type": "text/plain; charset=utf-8" }),
);

// ツール一覧（メタ情報のみ・認証不要）
app.get("/v1/tools", (c) =>
  c.json({
    ok: true,
    tools: TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description })),
  }),
);

// 無料APIキー自己申込（公開・認証不要。Free=100req/日。REQ-009/010・T-204）。
// 公開ゲート（SIGNUP_ENABLED・既定OFF・T-206）: 無効時はフォームを出さず受付停止を表示し、
// POSTは発行前に拒否する（利用規約なしでの公開受付を防ぐ）。
app.get("/signup", async (c) => {
  if (!isSignupEnabled(c.env)) {
    return c.html(signupClosedPageHtml(contactEmail(c)));
  }
  // 自動防御=段階②（SIGNUP自動閉鎖・T-403）: KVフラグのランタイム判定＝再デプロイ不要
  if (await activeSignupClosure(c.env, Date.now())) {
    return c.html(signupSuspendedPageHtml(contactEmail(c)));
  }
  return c.html(
    signupPageHtml({
      dailyLimit: 100,
      contactEmail: contactEmail(c),
      termsUrl: "/legal/terms",
      privacyUrl: "/legal/privacy",
      legalPending: LEGAL_PENDING,
    }),
  );
});

app.post("/signup", async (c) => {
  if (!isSignupEnabled(c.env)) {
    return c.json(
      {
        ok: false,
        error: {
          code: "SIGNUP_DISABLED",
          message: "現在、無料APIキーの自己申込は受付を停止しています（準備中）。",
        },
      },
      403,
    );
  }
  const nowMs = Date.now();
  // 申込レートは閉鎖中も計数する（攻撃の持続を観測し、閉鎖の自動延長に反映）
  deferGuardWork(c, trackAndDefend(c.env, "signup_attempt", nowMs));
  if (await activeSignupClosure(c.env, nowMs)) {
    return c.json(
      {
        ok: false,
        error: {
          code: "SIGNUP_SUSPENDED",
          message:
            "異常なアクセスの検知により、無料APIキーの自己申込を一時停止しています。時間をおいて再度お試しください。",
        },
      },
      403,
    );
  }
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(err("INVALID_ARGUMENT", "JSONボディが必要です", false), 400);
  }
  const b = (body ?? {}) as Record<string, unknown>;
  const ip =
    c.req.header("CF-Connecting-IP") ??
    c.req.header("X-Forwarded-For")?.split(",")[0]?.trim() ??
    "";
  // 自動防御=段階①強化中は申込ガードを絞る。強化値は設定（KV `guard:config`）由来を優先。
  const hardened = await isHardened(c.env, nowMs);
  const outcome = await selfSignup(
    c.env.DB,
    c.env.CACHE,
    {
      email: typeof b.email === "string" ? b.email : "",
      purpose: typeof b.purpose === "string" ? b.purpose : undefined,
      agree: b.agree === true,
      ip,
    },
    {
      hardened,
      hardenedGuards: hardened ? (await loadGuardConfig(c.env.CACHE)).signupHardened : undefined,
    },
  );
  if (!outcome.ok) {
    if (outcome.retryAfterSeconds) c.header("Retry-After", String(outcome.retryAfterSeconds));
    return c.json(
      { ok: false, error: { code: outcome.code, message: outcome.message } },
      outcome.status,
    );
  }
  deferGuardWork(c, trackAndDefend(c.env, "signup_issued", nowMs));
  return c.json({
    ok: true,
    key_id: outcome.keyId,
    api_key: outcome.apiKey,
    tier: outcome.tier,
    daily_limit: outcome.dailyLimit,
    notices: [
      "このキーは一度だけ表示されます。安全に保管してください（再表示・復旧はできません）。",
    ],
  });
});

// 法務3文書（利用規約・プライバシーポリシー・特商法表記）＝T-208改で確定・operative版を配信。
app.get("/legal/:doc", (c) => {
  const doc = c.req.param("doc");
  if (!isLegalDoc(doc)) {
    return c.json(err("NOT_FOUND", "存在しないパスです", false), ERROR_STATUS.NOT_FOUND);
  }
  return c.html(legalPageHtml(doc, contactEmail(c)));
});

// 認証→レート制限→使用量計測（/v1/tools より後に登録するため一覧には適用されない）
app.use("/v1/*", apiKeyAuth());
// /mcp はメソッド別ゲート（下の app.all("/mcp") 内）＝discovery系は認証不要・tools/callのみ認証。

app.post("/v1/:toolName", async (c) => {
  const name = c.req.param("toolName");
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) {
    return c.json(err("NOT_FOUND", `未知のツールです: ${name}`, false), ERROR_STATUS.NOT_FOUND);
  }
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(
      err("INVALID_ARGUMENT", "JSONボディが必要です", false),
      ERROR_STATUS.INVALID_ARGUMENT,
    );
  }
  const parsed = z.object(tool.inputShape).safeParse(body);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    return c.json(err("INVALID_ARGUMENT", detail, false), ERROR_STATUS.INVALID_ARGUMENT);
  }
  try {
    const envelope = await tool.handler(parsed.data as never, {
      env: c.env,
      cache: new SourceCache(c.env.CACHE),
      now: new Date(),
      keyId: c.get("keyId"),
    });
    return c.json(envelope);
  } catch (e) {
    const envelope = toErrEnvelope(e);
    const status = ERROR_STATUS[envelope.error.code];
    if (status >= 500) deferGuardWork(c, trackAndDefend(c.env, "server_error", Date.now()));
    return c.json(envelope, status);
  }
});

// A2A Agent Card（正規パス・A2A v1.0 §8.2。公開・認証不要）。/a2a/v1 の本番実測疎通の成立後に
// 公開（P-019・実装なき表明の禁止）。キャッシュ指針=仕様 §8.6（Cache-Control＋ETag）。
app.get("/.well-known/agent-card.json", (c) => {
  const base = new URL(c.req.url).origin;
  c.header("Cache-Control", "public, max-age=3600");
  c.header("ETag", `W/"${APP_VERSION}"`);
  return c.json(buildAgentCard(base));
});

// A2A（Agent2Agent）JSON-RPC バインディング（T-406・A2A v1.0＝src/a2a/server.ts）。
// 全メソッド認証必須（既存キー体系流用。discovery面は Agent Card が担うため開放メソッドなし）。
// 401 には認証チャレンジ情報を付す（仕様 §3.3.2 SHOULD）。
app.post("/a2a/v1", async (c) => {
  const errorResponse = await authenticateRequest(c);
  if (errorResponse) {
    const challenged = new Response(errorResponse.body, errorResponse);
    challenged.headers.set("WWW-Authenticate", 'Bearer realm="hojincheck", X-Api-Key');
    return challenged;
  }
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    body = undefined; // handleA2ARpc が JSONParseError(-32700) に写像する
  }
  const outcome = await handleA2ARpc(c.env, body, c.req.header("A2A-Version"), c.get("keyId"));
  if (outcome.serverError) deferGuardWork(c, trackAndDefend(c.env, "server_error", Date.now()));
  return c.json(outcome.body, outcome.status);
});
app.all("/a2a/v1", (c) => {
  c.header("Allow", "POST");
  return c.json(err("INVALID_ARGUMENT", "A2AエンドポイントはPOSTのみ受け付けます", false), 405);
});

// MCP（Streamable HTTP・ステートレス: リクエスト毎にサーバー＋トランスポートを生成）
// メソッド別ゲート（T-304・Q-002=A）: discovery系（initialize・tools/list等）は認証不要、
// tools/call等の特権メソッドのみ APIキー認証＋レート制限＋計測を要求する。
app.all("/mcp", async (c) => {
  // POST のみ JSON-RPC ボディを持つ。ボディは一度だけパースし transport へ渡す（二重読取回避）。
  let parsedBody: unknown;
  if (c.req.method === "POST") {
    try {
      parsedBody = await c.req.json();
    } catch {
      parsedBody = undefined; // 不正JSONは transport 側の JSON-RPC エラーに委ねる
    }
    if (mcpRequiresAuth(parsedBody)) {
      const errorResponse = await authenticateRequest(c);
      if (errorResponse) return errorResponse;
    }
  }
  const server = buildMcpServer(c.env, c.get("keyId"));
  const transport = new StreamableHTTPTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(c, parsedBody);
});

app.notFound((c) => c.json(err("NOT_FOUND", "存在しないパスです", false), ERROR_STATUS.NOT_FOUND));
app.onError((e, c) => {
  const envelope = toErrEnvelope(e);
  const status = ERROR_STATUS[envelope.error.code];
  if (status >= 500) deferGuardWork(c, trackAndDefend(c.env, "server_error", Date.now()));
  return c.json(envelope, status);
});

export default {
  fetch: app.fetch,
  // Cron（wrangler.jsonc production の crons から起動）: 週次アクティブキー集計＋月次メンテナンス（T-212）
  async scheduled(controller, env, _ctx) {
    const summary = await runScheduled(env, controller.cron, Date.now());
    console.log("scheduled", JSON.stringify(summary));
  },
} satisfies ExportedHandler<Env>;
