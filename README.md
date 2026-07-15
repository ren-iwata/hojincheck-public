# HojinCheck — Japanese corporate verification API

> *Hojin* (法人) is Japanese for "corporate entity."

**The standard tool for AI agents everywhere to work with Japanese corporate and government open data.**

HojinCheck is a **remote MCP server, REST API, and A2A agent** for verifying Japanese
companies against **Japanese government open data only** — corporate-number resolution
and verification, qualified invoice issuer (tax) registration checks, corporate
profiles, Japanese address normalization, and business-day calculations. Every
successful response embeds its data source(s), the retrieval timestamp, and the
notices required by each data source's terms of use.

This repository is the **public source mirror** of the hosted service at
[hojincheck.com](https://hojincheck.com). [日本語の概要はこちら](#日本語).

## Using the hosted service

HojinCheck is a *remote* server: you connect to it — there is nothing to install or
deploy.

|  |  |
|---|---|
| MCP endpoint (Streamable HTTP) | `https://hojincheck.com/mcp` |
| REST API | `POST https://hojincheck.com/v1/{tool}` — [`GET /v1/tools`](https://hojincheck.com/v1/tools) lists all tools and schemas |
| A2A endpoint | `POST https://hojincheck.com/a2a/v1` — Agent Card: [`/.well-known/agent-card.json`](https://hojincheck.com/.well-known/agent-card.json) |
| **Get an API key (free)** | [`https://hojincheck.com/signup`](https://hojincheck.com/signup) — Free tier: 100 requests/day |
| Documentation | [English](https://hojincheck.com/docs/en) ・ [日本語](https://hojincheck.com/docs/ja) ・ [llms.txt](https://hojincheck.com/llms.txt) |

Authentication: send your key as `Authorization: Bearer <key>` or `X-Api-Key: <key>`.
MCP discovery methods (`initialize`, `tools/list`, …) are open; `tools/call` requires a
key. Example MCP client configuration:

```json
{
  "mcpServers": {
    "hojincheck": {
      "type": "streamable-http",
      "url": "https://hojincheck.com/mcp",
      "headers": { "Authorization": "Bearer YOUR_API_KEY" }
    }
  }
}
```

## Tools

| Tool | What it does | Status (as of 2026-07-15) |
|---|---|---|
| `resolve_company` | Resolve a company name to corporate-number (法人番号) candidates | ⏳ Implemented; awaiting government Web-API ID issuance |
| `verify_company` | Verify a corporate number and its registered attributes | ⏳ Implemented; awaiting government Web-API ID issuance |
| `verify_invoice_number` | Check a qualified invoice issuer (T+13-digit) registration | ⏳ Implemented; NTA approval review pending |
| `get_company_profile` | Corporate profile from gBizINFO (fields with per-item provenance) | ✅ Live |
| `normalize_address` | Normalize a Japanese address to town/aza level (Address Base Registry + postal codes) | ✅ Live |
| `jp_calendar` | Japanese national holidays and business-day calculations | ✅ Live |

The three ⏳ tools are fully implemented but wait on government API credentials
(applications under review; expected late July–late August 2026). Until connected they
return an explicit `UPSTREAM_UNAVAILABLE` error (HTTP 503) in production — they never
fabricate data. Live status is always current at
[hojincheck.com/docs/en](https://hojincheck.com/docs/en).

## Architecture

A single Cloudflare Worker (TypeScript + [Hono](https://hono.dev)) serving MCP
(official TypeScript SDK, Streamable HTTP), REST, and A2A (JSON-RPC 2.0) from one
codebase:

- **KV** — response cache: per-source TTLs, stale-while-revalidate, stale-if-error
  (upstream-availability failures only), per-source rate-limit backoff with
  `Retry-After` respect, and in-flight request coalescing to protect upstreams.
- **D1** — API keys (hashed, never stored in plaintext), usage metering, weekly
  rollups, guard event log.
- **Durable Objects** — strongly consistent per-key rate limiting and anomaly counters.
- **R2** — government master data (Address Base Registry shards, postal codes).
- **Cron** — weekly active-key rollups; monthly maintenance (log retention, holiday
  master refresh).
- **Self-defense** — anomaly detection over six traffic metrics in fixed 10-minute
  windows with a staged automatic response (rate hardening → signup closure) and
  automatic recovery. Thresholds are runtime-configurable via KV; safe defaults are in
  [`guard.config.default.json`](guard.config.default.json).

```
src/
├── index.ts      # Worker entrypoint & routes (/, /mcp, /v1/*, /a2a/v1, /signup, /legal/*, /docs/*)
├── core/         # response envelope, cache (SWR), upstream backoff
├── tools/        # the six tools
├── upstream/     # government API clients (corporate number, invoice, gBizINFO)
├── mcp/          # MCP server + method-level auth gate
├── a2a/          # A2A server + Agent Card
├── auth/         # key auth, signup flow, usage metering, tier specs
├── ops/          # scheduled jobs, guard (anomaly detection), guard config
├── web/          # docs, llms.txt, legal pages, signup page
├── admin/        # operator-only key management (not exposed via HTTP)
└── data/         # bundled fixtures & local masters (holidays snapshot, sample regions)
```

## Data sources

Japanese government open data **only**:

1. **National Tax Agency** — Corporate Number System Web-API (法人番号システム)
2. **National Tax Agency** — Qualified Invoice Issuer Publication Web-API (適格請求書発行事業者公表システム)
3. **METI** — gBizINFO REST API v2
4. **Digital Agency** Address Base Registry ・ **Japan Post** postal-code data ・
   **Cabinet Office** national holidays CSV (bundled as local masters)

Design commitments, enforced in code and tests:

- Every response carries its source(s), retrieval timestamp, and source-mandated notices.
- No credit scoring or creditworthiness judgments — verification facts only.
- Sole-proprietor (personal) data is never cached or persisted, and there is no
  reverse-lookup or list-building surface.

## Self-hosting

The hosted service is the reference deployment, but this is a complete Cloudflare
Workers application you can run yourself:

```bash
npm ci
cp wrangler.jsonc.example wrangler.jsonc   # then fill in your own resource IDs
npm run check                              # typecheck + lint + full test suite
npm run dev                                # local dev (fixture upstreams, no tokens needed)
```

A production deployment additionally needs your own Cloudflare account (KV, D1, R2,
Durable Objects), your own government API credentials (gBizINFO token; corporate-number
and invoice Web-API IDs), and the R2 master data (`npm run sync:address`). See the
comments in [`wrangler.jsonc.example`](wrangler.jsonc.example),
[`.dev.vars.example`](.dev.vars.example), and
[`.cloudflare.env.example`](.cloudflare.env.example).

## About this mirror

- This is a public mirror of the private operational repository, synced **manually at
  project milestones**. Its history starts fresh here; internal documents, resource
  IDs, and secrets are excluded by design.
- Issues are welcome. Pull requests may not be merged directly — changes land through
  the operational repository and appear here at the next sync.
- Security reports: see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE).

---

## 日本語

> **日本の法人・政府オープンデータを、世界のあらゆるAIエージェントが扱えるようにする標準ツール。**

HojinCheckは、日本の**政府オープンデータのみ**を源とする法人確認の**リモートMCPサーバー
＋REST API＋A2Aエージェント**です。法人名→法人番号の解決、法人番号の実在検証、適格請求書
発行事業者（インボイス）登録番号の検証、法人プロファイル取得、日本住所の正規化、祝日・
営業日計算の6ツールを提供し、全ての成功応答にデータ源・取得日時・各源の規約所定の表示
文言（notices）が含まれます。

本リポジトリは、ホスト済みサービス [hojincheck.com](https://hojincheck.com) の
**公開ソースミラー**です。

### 利用方法（ホスト済みサービス）

リモートサーバーのため、インストールやデプロイは不要です。

- **MCP接続先**（Streamable HTTP）: `https://hojincheck.com/mcp`
- **REST API**: `POST https://hojincheck.com/v1/{tool}`（一覧は [`GET /v1/tools`](https://hojincheck.com/v1/tools)）
- **A2A**: `POST https://hojincheck.com/a2a/v1`（Agent Card: [`/.well-known/agent-card.json`](https://hojincheck.com/.well-known/agent-card.json)）
- **APIキー取得（無料）**: [`https://hojincheck.com/signup`](https://hojincheck.com/signup)（Freeプラン: 100リクエスト/日）
- **ドキュメント**: [日本語](https://hojincheck.com/docs/ja) ・ [English](https://hojincheck.com/docs/en) ・ [llms.txt](https://hojincheck.com/llms.txt)

認証は `Authorization: Bearer <key>` または `X-Api-Key: <key>`。MCPのdiscovery系
メソッド（`initialize`・`tools/list` 等）は認証不要、`tools/call` のみキーが必要です。

### ツールの状態（2026-07-15時点）

`get_company_profile`（gBizINFO）・`normalize_address`（アドレス・ベース・レジストリ）・
`jp_calendar`（祝日・営業日）の3ツールは**稼働中**です。`resolve_company`・
`verify_company`（法人番号システムWeb-API）は政府APIのID発行待ち、
`verify_invoice_number` は国税庁の審査承認待ちで、接続までの間、本番では明示的な
`UPSTREAM_UNAVAILABLE`（HTTP 503）を返します（データの捏造は行いません）。最新状態は
[hojincheck.com/docs/ja](https://hojincheck.com/docs/ja) を参照してください。

### アーキテクチャ

Cloudflare Workers（TypeScript＋Hono）単一Workerで MCP／REST／A2A を提供。
KV=キャッシュ（源別TTL・SWR・上流バックオフ）／D1=APIキー（ハッシュのみ保存）・使用量／
Durable Objects=レート制限・異常カウンタ／R2=政府マスターデータ／Cron=週次集計・月次
メンテナンス。6指標の異常検知と段階的自動防御（制限強化→申込閉鎖・自動復帰）を内蔵し、
しきい値はKVでランタイム調整可能（既定値=[`guard.config.default.json`](guard.config.default.json)）。

### 本ミラーについて

非公開の運用リポジトリから**節目ごとに手動で同期**する公開ミラーです（履歴は本リポジトリ
で新規に開始・内部文書やリソースID・シークレットは設計上含まれません）。Issueは歓迎です。
Pull Requestは直接マージされない場合があります（変更は運用リポジトリ経由で反映されます）。
脆弱性報告は [SECURITY.md](SECURITY.md) を参照してください。

### ライセンス

[MIT](LICENSE)
