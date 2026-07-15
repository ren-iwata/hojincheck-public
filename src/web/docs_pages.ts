// 利用者向けドキュメント（英・日）＋ llms.txt（T-207・REQ-011）。
// 本モジュールが配信の「正」: GET /llms.txt（text/plain）／GET /docs/{en,ja}（text/markdown）／
// GET /docs（言語索引HTML）／GET /（最小ランディング）。全て認証不要・自己完結（外部リソース依存なし）。
//
// 商品文言の拘束（裁定2026-07-12=92・01 拘束2）:
//   ①過大主張の禁止 — 実接続未了のツールは状態（審査待ち・ID発行待ち＝本番では503）を明示する。
//   ②normalize_address v1の粒度と限界（町字まで・街区符号/住居番号/地番/小字/京都通り名は対象外）を明示する。
//   ③個人事業主の公表情報の扱い（応答返却限定・検索面なし・不キャッシュ）を明示する（拘束1）。
// 状態記述は STATUS 定数に集約し、実接続の進展（T-107/108・T-210）時はここだけ更新する。
//
// 英語可読性の3点固定（T-301）: 「HojinCheck — Japanese corporate verification API
// (hojin = 法人/corporate entity)」の趣旨を llms.txt 冒頭・docs/en タイトル・各レジストリ掲載記述へ
// 統一適用する。変更時は3面同時に更新すること。

/** 状態記述の基準日（実接続の進展時に更新） */
export const DOCS_STATUS_DATE = "2026-07-14";

// 価格ティアv0.2（T-303掲載・D-058）。値の変更は発令によってのみ行う。
// 通貨: 課金通貨（JPY/USD）は課金開始時に確定（内部マイルストーンM4）。それまで
// 英語面=USD主（参考値・換算¥150/US$=(仮)D-058）＋JPY併記／日本語面=JPY主＋USD併記。
// 超過時: 停止しない——レート制限強化＋正規エンベロープ（429、課金開始後は402）で上位ティア案内。
// 有償ティアは公表のみで購入受付は課金開始時（過大主張の禁止=裁定1）。
const PRICING = {
  usdPerJpy: 150, // 換算根拠(仮): ¥150/US$（D-058）
  tiers: [
    {
      name: "Free",
      jpy: "¥0",
      usd: "US$0",
      quotaEn: "100 requests/day (JST) + 60/min burst",
      quotaJa: "100リクエスト/日（JST）＋60/分バースト",
      noteEn: "Self-signup",
      noteJa: "自己申込",
    },
    {
      name: "Starter",
      jpy: "¥2,980/月",
      usd: "~US$20/mo",
      quotaEn: "10,000 requests/month",
      quotaJa: "10,000リクエスト/月",
      noteEn: "",
      noteJa: "",
    },
    {
      name: "Pro",
      jpy: "¥9,800/月",
      usd: "~US$65/mo",
      quotaEn: "100,000 requests/month",
      quotaJa: "100,000リクエスト/月",
      noteEn: "Priority rate limits",
      noteJa: "優先レート",
    },
    {
      name: "Business",
      jpy: "¥29,800/月",
      usd: "~US$199/mo",
      quotaEn: "500,000 requests/month",
      quotaJa: "500,000リクエスト/月",
      noteEn: "Priority rate limits, self-serve",
      noteJa: "優先レート・セルフサーブ",
    },
  ],
} as const;

// 訴求軸の統一文言（T-303市場方針適合・英日は同一メッセージの翻訳。変更時は両面同時更新）
export const TAGLINE_EN =
  "The standard tool for AI agents everywhere to work with Japanese corporate and government open data.";
export const TAGLINE_JA =
  "日本の法人・政府オープンデータを、世界のあらゆるAIエージェントが扱えるようにする標準ツール。";

/**
 * 正規（canonical）オリジン（T-300後半・D-056）。独自ドメイン hojincheck.com を製品の正とする。
 * workers.dev サブドメインは併存（到達可能）だが、HTML公開面は rel="canonical" でこのオリジンを正と宣言する。
 * llms.txt / Markdown docs の自己参照URLはリクエストオリジン導出のまま（D-054・アクセスした面に追随）。
 */
export const CANONICAL_ORIGIN = "https://hojincheck.com";

// ツール可用性（実接続の進展時にここだけ更新する）。
// A2A Agent Card（src/a2a/agent_card.ts）のスキル状態記述もここを単一の正として参照する。
export const STATUS = {
  houjinBangou: {
    live: false,
    en: "Implementation complete; awaiting issuance of the government API application ID (applied 2026-07-13, expected late July to late August 2026). Until connected, this tool returns UPSTREAM_UNAVAILABLE (HTTP 503) in production.",
    ja: "実装済み。政府API（法人番号システムWeb-API）のアプリケーションID発行待ち（2026-07-13届出済み・発行目安2026年7月末〜8月末）。接続までの間、本番では UPSTREAM_UNAVAILABLE（HTTP 503）を返します。",
  },
  invoice: {
    live: false,
    en: "Implementation complete; the NTA Invoice Publication Web-API requires an approval-based review (applied 2026-07-12, expected mid to late August 2026). Until approved, this tool returns UPSTREAM_UNAVAILABLE (HTTP 503) in production.",
    ja: "実装済み。適格請求書発行事業者公表システムWeb-APIは国税庁の審査承認制で、審査待ちです（2026-07-12申請・目安2026年8月中旬〜下旬）。承認までの間、本番では UPSTREAM_UNAVAILABLE（HTTP 503）を返します。",
  },
  gbizinfo: {
    live: true,
    en: "Live (connected to gBizINFO REST API v2).",
    ja: "稼働中（Gビズインフォ REST API v2 に実接続済み）。",
  },
  localMaster: {
    live: true,
    en: "Live (driven by bundled government master data; unaffected by government API outages).",
    ja: "稼働中（政府マスターデータのローカル同梱駆動・政府API停止の影響を受けません）。",
  },
} as const;

const HOLIDAY_COVERAGE = { from: "1955-01-01", to: "2027-12-31" } as const;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;",
  );
}

export type DocsLang = "en" | "ja";

export function isDocsLang(v: string): v is DocsLang {
  return v === "en" || v === "ja";
}

// ---------------------------------------------------------------------------
// llms.txt（https://llmstxt.org/ 形式・英語基調）
// ---------------------------------------------------------------------------

export function llmsTxt(base: string, contactEmail: string): string {
  return `# HojinCheck

> HojinCheck — Japanese corporate verification API (hojin = 法人, Japanese for "corporate entity"). ${TAGLINE_EN} A remote MCP server and REST API for verifying Japanese companies against Japanese government open data: corporate-number resolution and verification, qualified invoice issuer (tax) registration checks, corporate profiles, Japanese address normalization, and business-day calculations. Every response embeds its data source and retrieval timestamp.

Key facts:

- Base URL: ${base}
- MCP endpoint (Streamable HTTP): ${base}/mcp
- REST: POST ${base}/v1/{tool_name} with a JSON body; tool catalog at GET ${base}/v1/tools (no auth required)
- Authentication: API key in \`Authorization: Bearer hjc_live_...\` or \`X-Api-Key\` header (both MCP and REST). Free tier: 100 requests/day (JST day boundary) with a 60 requests/minute burst limit.
- Pricing (tier plan v0.2, published): Free US$0 (¥0) 100 req/day; Starter ~US$20/mo (¥2,980) 10,000 req/mo; Pro ~US$65/mo (¥9,800) 100,000 req/mo with priority rate limits; Business ~US$199/mo (¥29,800) 500,000 req/mo, priority + self-serve; Enterprise custom (SLA / custom contract requirements only). USD figures are reference values (¥150/US$); the billing currency (JPY or USD) will be finalized at billing launch. Paid plans are not purchasable yet — only the free tier is issued today. Overage never hard-stops: rate limiting tightens and responses use the standard 429 envelope (and HTTP 402 once billing launches) with guidance to the next tier. Details: ${base}/docs/en
- Data sources: Japanese government open data only (NTA Corporate Number System Web-API, NTA Qualified Invoice Issuer Publication Web-API, gBizINFO v2 by METI, Address Base Registry by the Digital Agency + Japan Post postal codes, Cabinet Office national holidays CSV). No scraping, no third-party data.
- Tool availability as of ${DOCS_STATUS_DATE}: get_company_profile, normalize_address and jp_calendar are live. resolve_company, verify_company and verify_invoice_number are implemented but await government API credentials (applications under review); until connected they return UPSTREAM_UNAVAILABLE (HTTP 503) in production. See the docs for details.
- normalize_address v1 parses down to town/aza level (chōme included); block numbers, lot/house numbers, koaza and Kyoto street names are NOT parsed and are returned verbatim as a residual string (no speculative completion).
- For individual (sole-proprietor) invoice issuers, data is returned only as a response to a registration-number check; there is no name search and such responses are never cached.

## Docs

- [API documentation (English)](${base}/docs/en): full reference — authentication, endpoints, all 6 tools with inputs/outputs, response envelope, error codes, caching and freshness, rate limits, availability status
- [API documentation (Japanese) / APIドキュメント（日本語）](${base}/docs/ja): 日本語の完全リファレンス
- [Tool catalog (JSON)](${base}/v1/tools): machine-readable list of tool names and descriptions
- [Terms of Service (Japanese)](${base}/legal/terms)
- [Privacy Policy (Japanese)](${base}/legal/privacy)

## Optional

- [Health check](${base}/health): returns service name, version and environment
- [Free API key signup](${base}/signup): self-signup page; if signup is temporarily closed, contact ${contactEmail}
`;
}

// ---------------------------------------------------------------------------
// 英語ドキュメント（Markdown）
// ---------------------------------------------------------------------------

export function docsMarkdownEn(base: string, contactEmail: string): string {
  return `# HojinCheck — Japanese Corporate Verification API (hojin = 法人 / corporate entity)

API documentation ・ Status as of: ${DOCS_STATUS_DATE} ・ [日本語版はこちら](${base}/docs/ja) ・ [llms.txt](${base}/llms.txt)

${TAGLINE_EN} HojinCheck is a remote MCP server and REST API for verifying Japanese companies against Japanese **government open data only**. It provides six tools: corporate-number resolution and verification, qualified invoice issuer registration checks, corporate profiles, Japanese address normalization, and business-day calculations. Every successful response embeds its data source(s), the retrieval timestamp, and the notices required by each data source's terms.

- Base URL: \`${base}\`
- MCP endpoint (Streamable HTTP): \`${base}/mcp\`
- REST endpoint: \`POST ${base}/v1/{tool_name}\`

## Tool availability (read this first)

| Tool | Status |
|---|---|
| \`resolve_company\` | ${STATUS.houjinBangou.en} |
| \`verify_company\` | ${STATUS.houjinBangou.en} |
| \`verify_invoice_number\` | ${STATUS.invoice.en} |
| \`get_company_profile\` | ${STATUS.gbizinfo.en} |
| \`normalize_address\` | ${STATUS.localMaster.en} |
| \`jp_calendar\` | ${STATUS.localMaster.en} |

We deliberately list pending states instead of overclaiming. This table is updated as government credentials are issued.

## Authentication

All tool calls (MCP and REST) require an API key. Pass it as either header:

\`\`\`
Authorization: Bearer hjc_live_...
X-Api-Key: hjc_live_...
\`\`\`

- Free tier: **100 requests/day** (resets at midnight JST) and **60 requests/minute** burst. Exceeding either returns \`RATE_LIMITED\` (HTTP 429) with a \`Retry-After\` header. The \`X-RateLimit-Remaining-Day\` response header reports the remaining daily quota.
- Keys are issued via the self-signup page at [${base}/signup](${base}/signup). The key is shown **exactly once** at issuance and cannot be recovered. If signup is temporarily closed, contact ${contactEmail}.
- \`GET /v1/tools\` (tool catalog) and \`GET /health\` require no authentication.

## Pricing

Published tier plan (v0.2). USD amounts are **reference values** converted at ¥150/US$; the billing currency (JPY or USD) will be finalized at billing launch. **Paid plans are not purchasable yet** — only the free tier is issued today; paid-tier availability will be announced on this page.

| Plan | Price | Included usage | Notes |
|---|---|---|---|
| Free | ${PRICING.tiers[0].usd} (${PRICING.tiers[0].jpy.replace("/月", "")}) | ${PRICING.tiers[0].quotaEn} | ${PRICING.tiers[0].noteEn} |
| Starter | ${PRICING.tiers[1].usd} (${PRICING.tiers[1].jpy.replace("月", "mo")}) | ${PRICING.tiers[1].quotaEn} | ${PRICING.tiers[1].noteEn} |
| Pro | ${PRICING.tiers[2].usd} (${PRICING.tiers[2].jpy.replace("月", "mo")}) | ${PRICING.tiers[2].quotaEn} | ${PRICING.tiers[2].noteEn} |
| Business | ${PRICING.tiers[3].usd} (${PRICING.tiers[3].jpy.replace("月", "mo")}) | ${PRICING.tiers[3].quotaEn} | ${PRICING.tiers[3].noteEn} |
| Enterprise | Custom quote | Custom | For SLA / custom contract requirements only — contact ${contactEmail} |

**Overage never hard-stops your integration.** When a plan exceeds its included usage, requests are not cut off: rate limiting tightens, and responses use the standard error envelope — HTTP 429 \`RATE_LIMITED\` (and HTTP 402 once billing launches) — with guidance toward the next tier.

## Connecting via MCP

The MCP endpoint is stateless Streamable HTTP at \`${base}/mcp\`. Example configuration (Claude Code):

\`\`\`
claude mcp add --transport http hojincheck ${base}/mcp --header "Authorization: Bearer hjc_live_YOUR_KEY"
\`\`\`

Generic MCP client configuration:

\`\`\`json
{
  "mcpServers": {
    "hojincheck": {
      "type": "http",
      "url": "${base}/mcp",
      "headers": { "Authorization": "Bearer hjc_live_YOUR_KEY" }
    }
  }
}
\`\`\`

All six tools are exposed with the same names, input schemas and response envelope as the REST API (the tool result is the JSON envelope serialized as text).

## Calling via REST

\`POST ${base}/v1/{tool_name}\` with a JSON body matching the tool's input schema. Example:

\`\`\`
curl -X POST ${base}/v1/jp_calendar \\
  -H "Authorization: Bearer hjc_live_YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"op":"is_business_day","date":"2026-07-14"}'
\`\`\`

## Response envelope

Every response uses a common envelope. Success:

\`\`\`json
{
  "ok": true,
  "result": { "...tool-specific..." },
  "sources": [
    {
      "name": "国税庁法人番号システムWeb-API",
      "url": "https://www.houjin-bangou.nta.go.jp/webapi/",
      "retrieved_at": "2026-07-12T04:10:00Z",
      "cache": { "hit": true, "stored_at": "2026-07-12T01:00:00Z", "stale": false }
    }
  ],
  "notices": ["...notices required by the data source's terms..."]
}
\`\`\`

- \`sources[].retrieved_at\` is the moment the data was actually fetched from the upstream source — it is preserved even when the response is served from cache (freshness metadata).
- \`notices\` carries the attribution / non-endorsement statements required by each government data source. **Keep these notices visible when you display or pass on the data.**

Error:

\`\`\`json
{ "ok": false, "error": { "code": "RATE_LIMITED", "message": "...", "retryable": true }, "sources": [] }
\`\`\`

| Code | HTTP | Meaning |
|---|---|---|
| \`INVALID_ARGUMENT\` | 400 | Input failed validation (details in \`message\`) |
| \`UNAUTHORIZED\` | 401 | Missing, malformed or disabled API key |
| \`NOT_FOUND\` | 404 | Unknown tool or path |
| \`RATE_LIMITED\` | 429 | Your key exceeded its daily or burst limit (\`Retry-After\` set) |
| \`UPSTREAM_UNAVAILABLE\` | 503 | Government API unreachable / not yet connected, and no cache available |
| \`UPSTREAM_RATE_LIMITED\` | 503 | Upstream throttling; retry later |
| \`INTERNAL\` | 500 | Unexpected server error |

Note: "not found" **as data** (e.g. a corporate number with no registration) is not an error — tools return \`ok: true\` with \`exists: false\` / \`found: false\` / \`registered: false\`.

MCP note: errors are returned inside the tool result (same JSON envelope, \`isError: true\`), not as protocol errors.

## Caching and freshness

Responses are cached per data source (corporate-number lookups: 6–24h; invoice data: until the next 6:00 JST publication; gBizINFO: 7 days). When an upstream government API is down, a stale cached response may be served with \`cache.stale: true\` and the original \`retrieved_at\`, so you always know how fresh the data is. \`normalize_address\` and \`jp_calendar\` run on locally bundled master data and are unaffected by government API outages. **Exception: responses that contain individual (sole-proprietor) invoice data are never cached** (see below).

## Tools

### resolve_company — Resolve a company name to corporate number candidates

Status: ${STATUS.houjinBangou.en}

Finds corporate-number candidates from a Japanese company name, tolerant of notation variants (abbreviations like 「(株)」, full/half width, kana readings, old-style kanji). Returns candidates with a confidence score (0–1) and match-basis labels.

Input:

| Field | Type | Required | Description |
|---|---|---|---|
| \`name\` | string (1–100) | yes | Company name; notation variants accepted |
| \`address\` | string | no | Prefecture filter: 2-digit JIS X 0401 prefecture code, or 5 digits (prefecture + municipality code) |
| \`include_closed\` | boolean | no | Include closed corporations (default \`true\`) |
| \`limit\` | integer 1–50 | no | Max candidates returned (default 10) |

Result: \`query\` (normalized form, search name, detected legal form), \`total_count\`, \`returned\`, \`truncated\`, and \`candidates[]\` — each with \`corporate_number\`, \`name\`, \`furigana\`, \`kind\` (code + label), \`address\`, \`status\` (\`active\`/\`closed\`), \`confidence\` and \`match\` details.

Data source: NTA Corporate Number System Web-API.

### verify_company — Verify a corporate number

Status: ${STATUS.houjinBangou.en}

Validates a 13-digit corporate number (check-digit verified; invalid numbers are rejected as \`INVALID_ARGUMENT\`) and returns existence, registered name, head-office address, corporation kind, and closure status. \`include_history: true\` adds the change history (trade-name changes, relocations, closure).

Input:

| Field | Type | Required | Description |
|---|---|---|---|
| \`corporate_number\` | string | yes | 13-digit corporate number (full-width digits, hyphens, spaces tolerated) |
| \`include_history\` | boolean | no | Include change history (default \`false\`) |

Result: \`corporate_number\`, \`exists\`, \`company\` (record as above, or \`null\`), optional \`history[]\`. A number with no registration returns \`ok: true\` with \`exists: false\`.

Data source: NTA Corporate Number System Web-API.

### verify_invoice_number — Verify a qualified invoice issuer registration number

Status: ${STATUS.invoice.en}

Checks a qualified invoice issuer registration number (T + 13 digits) against the NTA publication system: registration existence, registration date, and revocation/expiration. \`on_date\` returns whether the registration was effective on that date (\`as_of\`). \`include_history: true\` adds the publication history.

Input:

| Field | Type | Required | Description |
|---|---|---|---|
| \`registration_number\` | string | yes | T + 13 digits (bare 13 digits, full-width, hyphens/spaces tolerated) |
| \`on_date\` | string \`YYYY-MM-DD\` | no | Reference date for effectiveness check |
| \`include_history\` | boolean | no | Include publication history (default \`false\`) |

Result: \`registered\`, \`status\` (\`active\` / \`revoked\` / \`expired\` / \`null\`), \`kind\`, \`name\`, \`trade_name\`, \`address\`, \`corporate_number\` (for corporations), registration/update/disposal/expire dates, optional \`as_of\` and \`history[]\`.

**Privacy design (individuals)**: input is a registration number only — **there is no name search and no reverse lookup**. Published information of individual (sole-proprietor) issuers is returned solely as the response to a number check and is **never cached or stored**. Do not use this tool to compile lists of individuals; that is prohibited by the Terms of Service.

Data source: NTA Qualified Invoice Issuer Publication System Web-API.

### get_company_profile — Corporate profile from gBizINFO

Status: ${STATUS.gbizinfo.en}

Returns the gBizINFO profile for a corporate number (check-digit verified): location, representative, capital, employee counts and other attributes — together with **per-field provenance metadata** (\`source\`, last acquisition date, etc.) passed through from gBizINFO v2, and an attribution string (with date of use) as required by the gBizINFO terms.

Input:

| Field | Type | Required | Description |
|---|---|---|---|
| \`corporate_number\` | string | yes | 13-digit corporate number (full-width digits, hyphens, spaces tolerated) |

Result: \`found\` (a company not listed in gBizINFO returns \`ok: true\` with \`found: false\`), \`profile\`, \`metadata\` (per-field provenance), \`attribution\`.

Data source: gBizINFO REST API v2 (METI).

### normalize_address — Normalize and decompose a Japanese address

Status: ${STATUS.localMaster.en}

Normalizes a Japanese address string, decomposes it into prefecture / municipality / town-aza (chō-aza: ōaza, town name and chōme), resolves the official town-aza ID from the Address Base Registry, and cross-checks the postal code (mismatches are reported as mismatches, never silently corrected).

**v1 granularity and limits (read carefully)**: decomposition goes down to town/aza level (chōme included). **Block numbers (gaiku), lot/house numbers (banchi, jūkyo bangō), koaza, and Kyoto street names are NOT parsed** — the unparsed remainder is returned verbatim in \`residual\` (and \`skipped\` for segments between municipality and town). There is **no speculative completion**.

Input:

| Field | Type | Required | Description |
|---|---|---|---|
| \`address\` | string (1–200) | yes | Japanese address (postal code may be embedded; notation variants tolerated) |
| \`postal_code\` | string \`NNN-NNNN\` | no | Postal code passed separately (takes precedence over one embedded in \`address\`) |

Result: \`normalized\`, \`resolved\` (\`prefecture\` / \`city\` / \`town\` with codes and the ABR town-aza ID), \`residual\`, \`skipped\`, optional \`ambiguous_cities\`, \`postal\` (match check), \`confidence\`, \`match\`, and \`master_versions\` (data dates of the ABR and postal masters).

Data sources: Address Base Registry town-aza master (Digital Agency) + Japan Post postal code data (locally synchronized masters).

### jp_calendar — Japanese holidays and business-day calculations

Status: ${STATUS.localMaster.en}

Holiday determination and business-day arithmetic based on the Cabinet Office "National Holidays" CSV. Business day = not a weekend and not a national holiday; set \`year_end_as_holiday: true\` to also treat Dec 29 – Jan 3 as non-business days (government/bank custom).

Input:

| Field | Type | Required | Description |
|---|---|---|---|
| \`op\` | enum | yes | \`is_business_day\` / \`next_business_day\` / \`prev_business_day\` / \`add_business_days\` / \`list_holidays\` |
| \`date\` | \`YYYY-MM-DD\` | for date ops | Reference date |
| \`days\` | integer −1000…1000 | for \`add_business_days\` | Business days to add (negative = backwards) |
| \`from\`, \`to\` | \`YYYY-MM-DD\` | for \`list_holidays\` | Period |
| \`year_end_as_holiday\` | boolean | no | Treat Dec 29 – Jan 3 as non-business (default \`false\`) |

Holiday data coverage: **${HOLIDAY_COVERAGE.from} to ${HOLIDAY_COVERAGE.to}** (the Cabinet Office adds the next year's data around each February; the bundled snapshot is refreshed monthly). Dates outside the coverage return \`INVALID_ARGUMENT\` with the coverage range.

Data source: Cabinet Office "National Holidays" CSV.

## Data sources and attribution

| Source | Publisher |
|---|---|
| Corporate Number System Web-API | National Tax Agency (NTA) |
| Qualified Invoice Issuer Publication System Web-API | National Tax Agency (NTA) |
| gBizINFO REST API v2 | Ministry of Economy, Trade and Industry (METI) |
| Address Base Registry (town-aza master) | Digital Agency |
| Postal code data | Japan Post |
| "National Holidays" CSV | Cabinet Office |

The service edits and processes these sources; **its content is not endorsed or guaranteed by the NTA or any other agency**. Each response's \`notices\` array carries the exact statements required by the respective source's terms — retain them when redisplaying the data.

## Legal

- [Terms of Service](${base}/legal/terms) ・ [Privacy Policy](${base}/legal/privacy) ・ [Commercial Transactions Act notice](${base}/legal/tokusho) (all in Japanese)
- Not for credit decisions: HojinCheck returns public-registry facts with provenance; it does not provide creditworthiness judgments.
- Contact: ${contactEmail}
`;
}

// ---------------------------------------------------------------------------
// 日本語ドキュメント（Markdown）
// ---------------------------------------------------------------------------

export function docsMarkdownJa(base: string, contactEmail: string): string {
  return `# HojinCheck APIドキュメント

状態基準日: ${DOCS_STATUS_DATE} ・ [English version](${base}/docs/en) ・ [llms.txt](${base}/llms.txt)

${TAGLINE_JA} HojinCheckは、日本の**政府オープンデータのみ**を源とする法人確認のリモートMCPサーバー＋REST APIです。法人名→法人番号の解決、法人番号の実在検証、適格請求書発行事業者（インボイス）登録番号の検証、法人プロファイル取得、日本住所の正規化、祝日・営業日計算の6ツールを提供します。全ての成功応答に、データ源・取得日時・各源の規約所定の表示文言（notices）が含まれます。

- ベースURL: \`${base}\`
- MCPエンドポイント（Streamable HTTP）: \`${base}/mcp\`
- RESTエンドポイント: \`POST ${base}/v1/{ツール名}\`

## ツール別の提供状態（最初にお読みください）

| ツール | 状態 |
|---|---|
| \`resolve_company\` | ${STATUS.houjinBangou.ja} |
| \`verify_company\` | ${STATUS.houjinBangou.ja} |
| \`verify_invoice_number\` | ${STATUS.invoice.ja} |
| \`get_company_profile\` | ${STATUS.gbizinfo.ja} |
| \`normalize_address\` | ${STATUS.localMaster.ja} |
| \`jp_calendar\` | ${STATUS.localMaster.ja} |

過大な表示を避けるため、未接続の状態をそのまま記載しています。政府APIの認証情報が発行され次第、本表を更新します。

## 認証

ツール呼び出し（MCP・RESTとも）にはAPIキーが必要です。以下いずれかのヘッダで渡してください。

\`\`\`
Authorization: Bearer hjc_live_...
X-Api-Key: hjc_live_...
\`\`\`

- Freeプラン: **100リクエスト/日**（日本時間の日付で更新）＋バースト**60リクエスト/分**。超過時は \`RATE_LIMITED\`（HTTP 429・\`Retry-After\` 付き）。応答ヘッダ \`X-RateLimit-Remaining-Day\` で当日の残数を返します。
- キーは自己申込ページ [${base}/signup](${base}/signup) で発行します。キーは発行時に**一度だけ**表示され、再表示・復旧はできません。受付を一時停止している場合は ${contactEmail} までご連絡ください。
- \`GET /v1/tools\`（ツール一覧）と \`GET /health\` は認証不要です。

## 料金プラン

料金ティア（v0.2）の公表値です。JPY建てを主とし、USDは**参考値**（¥150/US$換算）です。課金通貨（JPY/USD）は課金開始時に確定します。**有償プランの購入受付は未開始**です——現時点で発行できるのはFreeのみで、受付開始は本ページで案内します。

| プラン | 料金 | 含まれる利用量 | 備考 |
|---|---|---|---|
| Free | ${PRICING.tiers[0].jpy}（${PRICING.tiers[0].usd}） | ${PRICING.tiers[0].quotaJa} | ${PRICING.tiers[0].noteJa} |
| Starter | ${PRICING.tiers[1].jpy}（参考 ${PRICING.tiers[1].usd.replace("/mo", "/月")}） | ${PRICING.tiers[1].quotaJa} | ${PRICING.tiers[1].noteJa} |
| Pro | ${PRICING.tiers[2].jpy}（参考 ${PRICING.tiers[2].usd.replace("/mo", "/月")}） | ${PRICING.tiers[2].quotaJa} | ${PRICING.tiers[2].noteJa} |
| Business | ${PRICING.tiers[3].jpy}（参考 ${PRICING.tiers[3].usd.replace("/mo", "/月")}） | ${PRICING.tiers[3].quotaJa} | ${PRICING.tiers[3].noteJa} |
| Enterprise | 応相談 | 個別 | SLA・個別契約要件がある場合のみ——${contactEmail} まで |

**超過時もサービスを停止しません。** 含まれる利用量を超えた場合、リクエストを遮断するのではなくレート制限を強化し、正規のエラーエンベロープ——HTTP 429 \`RATE_LIMITED\`（課金開始後はHTTP 402）——で上位プランをご案内します。

## MCPでの接続

MCPエンドポイントはステートレスなStreamable HTTPです（\`${base}/mcp\`）。設定例（Claude Code）:

\`\`\`
claude mcp add --transport http hojincheck ${base}/mcp --header "Authorization: Bearer hjc_live_YOUR_KEY"
\`\`\`

一般的なMCPクライアント設定:

\`\`\`json
{
  "mcpServers": {
    "hojincheck": {
      "type": "http",
      "url": "${base}/mcp",
      "headers": { "Authorization": "Bearer hjc_live_YOUR_KEY" }
    }
  }
}
\`\`\`

6ツールはREST APIと同一の名称・入力スキーマ・応答エンベロープで公開されます（ツール結果はJSONエンベロープのテキスト）。

## RESTでの呼び出し

\`POST ${base}/v1/{ツール名}\` にJSONボディを送ります。例:

\`\`\`
curl -X POST ${base}/v1/jp_calendar \\
  -H "Authorization: Bearer hjc_live_YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"op":"is_business_day","date":"2026-07-14"}'
\`\`\`

## 応答エンベロープ

全応答が共通形式です。成功時:

\`\`\`json
{
  "ok": true,
  "result": { "...ツール固有..." },
  "sources": [
    {
      "name": "国税庁法人番号システムWeb-API",
      "url": "https://www.houjin-bangou.nta.go.jp/webapi/",
      "retrieved_at": "2026-07-12T04:10:00Z",
      "cache": { "hit": true, "stored_at": "2026-07-12T01:00:00Z", "stale": false }
    }
  ],
  "notices": ["...各データ源の規約所定の表示文言..."]
}
\`\`\`

- \`sources[].retrieved_at\` は上流（データ源）から実際に取得した日時です。キャッシュ応答でも取得時点を保持します（鮮度メタ）。
- \`notices\` には各政府データ源の規約が求める出典表示・非保証文言が入ります。**データを表示・再提示する際はこの文言を保持してください。**

エラー時:

\`\`\`json
{ "ok": false, "error": { "code": "RATE_LIMITED", "message": "...", "retryable": true }, "sources": [] }
\`\`\`

| コード | HTTP | 意味 |
|---|---|---|
| \`INVALID_ARGUMENT\` | 400 | 入力の検証エラー（詳細は \`message\`） |
| \`UNAUTHORIZED\` | 401 | APIキーの欠落・不正・無効化済み |
| \`NOT_FOUND\` | 404 | 未知のツール・パス |
| \`RATE_LIMITED\` | 429 | キーの日次/バースト上限超過（\`Retry-After\` 付き） |
| \`UPSTREAM_UNAVAILABLE\` | 503 | 政府APIに接続不可（未接続を含む）かつキャッシュ不在 |
| \`UPSTREAM_RATE_LIMITED\` | 503 | 上流のレート制限中。時間をおいて再試行 |
| \`INTERNAL\` | 500 | 予期しないサーバーエラー |

補足: 「データとしての不存在」（例: 登録のない法人番号）はエラーではなく、\`ok: true\` のまま \`exists: false\` / \`found: false\` / \`registered: false\` で返します。

MCPでは、エラーもツール結果内で同じJSONエンベロープとして返します（\`isError: true\`）。

## キャッシュと鮮度

応答はデータ源ごとにキャッシュされます（法人番号照会: 6〜24時間／インボイス公表データ: 翌朝6時JSTの公表更新まで／gBizINFO: 7日）。政府API停止時は、期限切れキャッシュを \`cache.stale: true\`＋元の \`retrieved_at\` 付きで返すことがあり、鮮度は常に判別できます。\`normalize_address\` と \`jp_calendar\` はローカルマスター駆動のため政府API停止の影響を受けません。**例外: 個人事業主のインボイス情報を含む応答は一切キャッシュしません**（後述）。

## ツール

### resolve_company — 法人名から法人番号を解決

状態: ${STATUS.houjinBangou.ja}

法人名（「(株)」等の略記・全半角・かな/カナ・旧字体の表記ゆれ対応）から法人番号の候補を検索し、確度スコア（0〜1）と根拠ラベル付きで返します。

入力:

| 項目 | 型 | 必須 | 説明 |
|---|---|---|---|
| \`name\` | string（1〜100） | ○ | 法人名（表記ゆれ可） |
| \`address\` | string | − | 所在地絞り込み: 都道府県コード2桁（JIS X 0401）または＋市区町村コード3桁の計5桁 |
| \`include_closed\` | boolean | − | 閉鎖法人を含める（既定 \`true\`） |
| \`limit\` | integer 1〜50 | − | 候補数上限（既定10） |

結果: \`query\`（正規化形・検索名・法人格）、\`total_count\`、\`returned\`、\`truncated\`、\`candidates[]\`（\`corporate_number\`・\`name\`・\`furigana\`・\`kind\`（コード＋ラベル）・\`address\`・\`status\`（\`active\`/\`closed\`）・\`confidence\`・\`match\`）。

データ源: 国税庁法人番号システムWeb-API。

### verify_company — 法人番号の実在検証

状態: ${STATUS.houjinBangou.ja}

法人番号13桁をチェックディジット検証のうえ（不正は \`INVALID_ARGUMENT\`）、実在・商号・本店所在地・法人種別・閉鎖ステータスを返します。\`include_history: true\` で商号変更・所在地変更・閉鎖等の履歴も返します。

入力:

| 項目 | 型 | 必須 | 説明 |
|---|---|---|---|
| \`corporate_number\` | string | ○ | 法人番号13桁（全角・ハイフン・空白は吸収） |
| \`include_history\` | boolean | − | 履歴を含める（既定 \`false\`） |

結果: \`corporate_number\`・\`exists\`・\`company\`（レコード。なければ \`null\`）・\`history[]\`（任意）。登録がない番号は \`ok: true\`＋\`exists: false\` で返します。

データ源: 国税庁法人番号システムWeb-API。

### verify_invoice_number — 適格請求書発行事業者登録番号の検証

状態: ${STATUS.invoice.ja}

登録番号（T＋13桁）を国税庁公表システムに照会し、登録有無・登録年月日・取消/失効を返します。\`on_date\` 指定時はその基準日時点の有効性を \`as_of\` で返します。\`include_history: true\` で公表履歴も返します。

入力:

| 項目 | 型 | 必須 | 説明 |
|---|---|---|---|
| \`registration_number\` | string | ○ | T＋13桁（Tなし13桁・全角・ハイフン/空白は吸収） |
| \`on_date\` | \`YYYY-MM-DD\` | − | 基準日時点の有効性判定 |
| \`include_history\` | boolean | − | 公表履歴を含める（既定 \`false\`） |

結果: \`registered\`・\`status\`（\`active\`/\`revoked\`/\`expired\`/\`null\`）・\`kind\`・\`name\`・\`trade_name\`・\`address\`・\`corporate_number\`（法人の場合）・登録/更新/取消/失効の各日付・\`as_of\`（任意）・\`history[]\`（任意）。

**個人事業主の取り扱い（プライバシー設計）**: 入力は登録番号のみで、**氏名等による検索・逆引き機能はありません**。個人事業主の公表情報は登録番号確認の応答返却に限定し、**キャッシュ・保存を一切行いません**。本ツールを個人の名簿作成等に用いることは利用規約で禁止しています。

データ源: 国税庁適格請求書発行事業者公表システムWeb-API。

### get_company_profile — 法人プロファイル取得（gBizINFO）

状態: ${STATUS.gbizinfo.ja}

法人番号（チェックディジット検証つき）からgBizINFOの法人プロファイル（所在地・代表者・資本金・従業員数等）を返します。gBizINFO v2の**項目別の出典・最終取得日メタ**（\`metadata\`）を透過し、規約所定の出典表示文字列（利用日付き・\`attribution\`）を含みます。

入力:

| 項目 | 型 | 必須 | 説明 |
|---|---|---|---|
| \`corporate_number\` | string | ○ | 法人番号13桁（全角・ハイフン・空白は吸収） |

結果: \`found\`（gBizINFOに掲載がない場合は \`ok: true\`＋\`found: false\`）・\`profile\`・\`metadata\`（項目別メタ）・\`attribution\`。

データ源: Gビズインフォ REST API v2（経済産業省）。

### normalize_address — 日本住所の正規化・要素分解・郵便番号照合

状態: ${STATUS.localMaster.ja}

日本の住所文字列を正規化し、都道府県／市区町村／町字（大字・町名＋丁目）に分解、アドレス・ベース・レジストリの町字IDを解決し、郵便番号と照合します（不一致は不一致として明示し、勝手に補正しません）。

**v1の粒度と限界（必読）**: 分解は町字（大字・丁目）までです。**街区符号・住居番号・地番・小字・京都の通り名は解析対象外**で、未解析部分は \`residual\`（市区町村と町字の間は \`skipped\`）にそのまま返します。**推測による補完は行いません。**

入力:

| 項目 | 型 | 必須 | 説明 |
|---|---|---|---|
| \`address\` | string（1〜200） | ○ | 日本の住所文字列（郵便番号含み可・表記ゆれ可） |
| \`postal_code\` | \`NNN-NNNN\` | − | 郵便番号を別引数で渡す場合（住所内の記載より優先） |

結果: \`normalized\`・\`resolved\`（\`prefecture\`/\`city\`/\`town\`＝各コード＋ABR町字ID）・\`residual\`・\`skipped\`・\`ambiguous_cities\`（同名市で一意化不能な場合）・\`postal\`（照合結果）・\`confidence\`・\`match\`・\`master_versions\`（マスターのデータ日付）。

データ源: アドレス・ベース・レジストリ町字マスター（デジタル庁）＋日本郵便郵便番号データ（ローカルマスター駆動）。

### jp_calendar — 日本の祝日・営業日計算

状態: ${STATUS.localMaster.ja}

内閣府「国民の祝日」CSV準拠の祝日判定・営業日計算です。営業日＝土日・祝日以外。\`year_end_as_holiday: true\` で12/29〜1/3も非営業日として扱います（官公庁・銀行休業の慣行）。

入力:

| 項目 | 型 | 必須 | 説明 |
|---|---|---|---|
| \`op\` | enum | ○ | \`is_business_day\`／\`next_business_day\`／\`prev_business_day\`／\`add_business_days\`／\`list_holidays\` |
| \`date\` | \`YYYY-MM-DD\` | 日付系opで○ | 基準日 |
| \`days\` | integer −1000〜1000 | \`add_business_days\`で○ | 加算する営業日数（負数=遡り） |
| \`from\`・\`to\` | \`YYYY-MM-DD\` | \`list_holidays\`で○ | 期間 |
| \`year_end_as_holiday\` | boolean | − | 12/29〜1/3を非営業日扱い（既定 \`false\`） |

祝日データ収録範囲: **${HOLIDAY_COVERAGE.from}〜${HOLIDAY_COVERAGE.to}**（内閣府CSVは毎年2月頃に翌年分が追加され、同梱スナップショットを月次で追随）。範囲外の日付は \`INVALID_ARGUMENT\`（収録範囲付き）を返します。

データ源: 内閣府「国民の祝日」CSV。

## データ源と出典表示

| データ源 | 提供元 |
|---|---|
| 法人番号システムWeb-API | 国税庁 |
| 適格請求書発行事業者公表システムWeb-API | 国税庁 |
| Gビズインフォ REST API v2 | 経済産業省 |
| アドレス・ベース・レジストリ（町字マスター） | デジタル庁 |
| 郵便番号データ | 日本郵便 |
| 「国民の祝日」CSV | 内閣府 |

本サービスは上記データを編集・加工して提供するものであり、**サービスの内容が国税庁その他の政府機関によって保証されたものではありません**。各応答の \`notices\` に、各源の規約が定める表示文言をそのまま含めています。データの再表示時はこの文言を保持してください。

## 法務・その他

- [利用規約](${base}/legal/terms) ・ [プライバシーポリシー](${base}/legal/privacy) ・ [特定商取引法に基づく表記](${base}/legal/tokusho)
- 与信判断は提供しません: 本サービスは公的登録情報の事実と出典を返すものであり、信用力の判断・格付けを提供するものではありません。
- お問い合わせ: ${contactEmail}
`;
}

// ---------------------------------------------------------------------------
// /docs 索引・/ ランディング（自己完結HTML・legal_pages.tsと同方針）
// ---------------------------------------------------------------------------

function htmlShell(title: string, bodyHtml: string, canonicalPath = "/"): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="canonical" href="${CANONICAL_ORIGIN}${canonicalPath}">
<title>${esc(title)}</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; line-height: 1.7;
    max-width: 760px; margin: 0 auto; padding: 24px; }
  h1 { font-size: 1.5rem; }
  ul { padding-left: 1.4em; }
  li { margin: 6px 0; }
  .muted { color: rgba(128,128,128,1); font-size: .9rem; }
  code { font-family: ui-monospace, monospace; }
</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

export function docsIndexHtml(): string {
  return htmlShell(
    "HojinCheck — Documentation",
    `<h1>HojinCheck — Documentation</h1>
<ul>
<li><a href="/docs/en">API documentation (English)</a></li>
<li><a href="/docs/ja">APIドキュメント（日本語）</a></li>
<li><a href="/llms.txt">llms.txt</a>（AIエージェント向け索引 / index for AI agents）</li>
<li><a href="/v1/tools">Tool catalog (JSON)</a></li>
</ul>
<p class="muted"><a href="/">Top</a> ・ <a href="/legal/terms">利用規約</a> ・ <a href="/legal/privacy">プライバシーポリシー</a></p>`,
    "/docs",
  );
}

export function landingHtml(): string {
  return htmlShell(
    "HojinCheck — 日本の法人確認 MCP/REST API",
    `<h1>HojinCheck</h1>
<p><strong>${esc(TAGLINE_JA)}</strong><br>
<strong>${esc(TAGLINE_EN)}</strong></p>
<p>日本の政府オープンデータのみを源とする法人確認のリモートMCPサーバー＋REST API。全応答に出典と取得日時を含みます。<br>
Remote MCP server + REST API for verifying Japanese companies against Japanese government open data. Every response includes its sources and retrieval timestamps.</p>
<ul>
<li><a href="/docs/en">API documentation (English)</a> ・ <a href="/docs/ja">APIドキュメント（日本語）</a></li>
<li><a href="/llms.txt">llms.txt</a>（AIエージェント向け / for AI agents）</li>
<li><a href="/v1/tools">Tool catalog (JSON)</a> ・ <a href="/health">Health</a></li>
<li><a href="/signup">無料APIキーの申込み / Free API key signup</a></li>
<li><a href="/legal/terms">利用規約</a> ・ <a href="/legal/privacy">プライバシーポリシー</a> ・ <a href="/legal/tokusho">特定商取引法に基づく表記</a></li>
</ul>
<p class="muted">MCP endpoint: <code>/mcp</code>（Streamable HTTP） ・ REST: <code>POST /v1/{tool}</code></p>`,
  );
}
