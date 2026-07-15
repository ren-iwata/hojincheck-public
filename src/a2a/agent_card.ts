// A2A Agent Card（T-406・A2A v1.0 §4.4/§8）。正規配置 = GET /.well-known/agent-card.json（公開・認証不要）。
// 公開の順序規律（P-019・実装なき表明の禁止）: /a2a/v1 の本番実測疎通が成立してから本ルートを配線する。
//
// 記述の拘束:
//   - 説明は統一タグライン（docs_pages.ts TAGLINE_EN）＋英語可読性3点固定に準拠。
//   - スキル状態は docs_pages.ts STATUS を単一の正として参照（未接続3ツールの状態明示=裁定1）。
//   - verify_invoice_number は確認応答限定・名簿化/逆引き禁止（P-018・拘束1）をスキル記述に明記。
//   - capabilities は実装済み機能のみ宣言（streaming/pushNotifications/extendedAgentCard=false）。
import { APP_VERSION } from "../version";
import { DOCS_STATUS_DATE, STATUS, TAGLINE_EN } from "../web/docs_pages";
import { A2A_ENDPOINT_PATH, A2A_PROTOCOL_VERSION } from "./server";

interface AgentSkill {
  id: string;
  name: string;
  description: string;
  tags: string[];
  examples: string[];
  inputModes: string[];
  outputModes: string[];
}

const JSON_MODES = ["application/json"];

function skill(def: {
  id: string;
  name: string;
  description: string;
  status: string;
  tags: string[];
  example: Record<string, unknown>;
}): AgentSkill {
  return {
    id: def.id,
    name: def.name,
    description: `${def.description} Status: ${def.status}`,
    tags: def.tags,
    examples: [JSON.stringify({ skill: def.id, params: def.example })],
    inputModes: JSON_MODES,
    outputModes: JSON_MODES,
  };
}

// 6ツール=6スキル（一行説明は統一タグラインの EN one-liner を基点に詳細化）
function buildSkills(): AgentSkill[] {
  return [
    skill({
      id: "resolve_company",
      name: "Resolve Company Name to Corporate Number",
      description:
        "Resolve a Japanese company name (tolerant of spelling variants and kana) to corporate-number candidates with confidence scores (0-1, with evidence labels). Source: NTA Corporate Number System Web-API.",
      status: STATUS.houjinBangou.en,
      tags: ["japan", "corporate", "corporate-number", "houjin-bangou", "verification"],
      example: { name: "トヨタ自動車" },
    }),
    skill({
      id: "verify_company",
      name: "Verify Corporate Number",
      description:
        "Verify a 13-digit Japanese corporate number (check-digit validated): existence, registered name, head-office address, entity kind and closure status; optional change history. Source: NTA Corporate Number System Web-API.",
      status: STATUS.houjinBangou.en,
      tags: ["japan", "corporate", "corporate-number", "kyc", "verification"],
      example: { corporate_number: "1180301018771" },
    }),
    skill({
      id: "verify_invoice_number",
      name: "Verify Qualified Invoice Issuer Registration",
      description:
        "Check a qualified invoice issuer registration number (T + 13 digits) against the NTA Invoice Publication System: registration status, registration date, revocation/expiry; optional as-of-date validity and publication history. Confirmation-only by design: input is a registration number only — no name-based search, no reverse lookup, and no list/roster building (restricted by the data source's terms; publication data for sole proprietors is returned in the response only and never cached or stored). Source: NTA Qualified Invoice Issuer Publication System Web-API.",
      status: STATUS.invoice.en,
      tags: ["japan", "invoice", "tax", "compliance", "verification"],
      example: { registration_number: "T1180301018771" },
    }),
    skill({
      id: "get_company_profile",
      name: "Get Company Profile (gBizINFO)",
      description:
        "Corporate profile for a 13-digit Japanese corporate number from gBizINFO REST API v2 (METI): address, representative, capital, employees and more, with per-field source and last-retrieved metadata.",
      status: STATUS.gbizinfo.en,
      tags: ["japan", "corporate", "gbizinfo", "company-profile", "open-data"],
      example: { corporate_number: "1180301018771" },
    }),
    skill({
      id: "normalize_address",
      name: "Normalize Japanese Address",
      description:
        "Normalize a Japanese address, decompose it to prefecture / municipality / town-aza level, resolve Address-Base-Registry town IDs, and cross-check the postal code (mismatches are reported, not silently fixed). v1 granularity: parsing stops at town/aza level — block/house numbers, lot numbers, koaza and Kyoto street names are returned as an unparsed remainder (no guessing). Sources: Digital Agency Address-Base-Registry + Japan Post postal-code data (bundled local masters).",
      status: STATUS.localMaster.en,
      tags: ["japan", "address-normalization", "postal-code", "open-data"],
      example: { address: "東京都千代田区霞が関1丁目1-1" },
    }),
    skill({
      id: "jp_calendar",
      name: "Japanese Holidays and Business Days",
      description:
        "Japanese national holiday lookup and business-day calculations (Cabinet Office national holiday CSV): is-business-day checks, adding business days, counting business days in a range; optional year-end (Dec 29 - Jan 3) handling.",
      status: STATUS.localMaster.en,
      tags: ["japan", "holidays", "business-days", "calendar"],
      example: { op: "is_business_day", date: "2026-01-01" },
    }),
  ];
}

/**
 * Agent Card を組み立てる。base はリクエストオリジン導出（D-054 と同輪郭・独自ドメイン移行に追随）。
 * 必須フィールド（proto REQUIRED）: name / description / supportedInterfaces / version /
 * capabilities / defaultInputModes / defaultOutputModes / skills。
 */
export function buildAgentCard(base: string): Record<string, unknown> {
  return {
    name: "HojinCheck",
    description:
      `HojinCheck — Japanese corporate verification API (hojin = 法人, Japanese for "corporate entity"). ${TAGLINE_EN} ` +
      "Six skills over Japanese government open data: corporate-number resolution and verification, qualified invoice issuer (tax) registration checks, corporate profiles, Japanese address normalization, and business-day calculations. " +
      "Every response embeds its data sources and retrieval timestamps. " +
      'Invoke a skill by sending a message whose data part (application/json) is {"skill": "<skill id>", "params": {...}}; the reply is a direct message whose data part is a JSON envelope (ok, result, sources, notices). ' +
      "Business-level failures (e.g. a data source awaiting government credentials) are returned inside that envelope as ok:false with a structured error code such as UPSTREAM_UNAVAILABLE, not as protocol errors. " +
      `Tool availability as of ${DOCS_STATUS_DATE} is stated per skill. ` +
      `API keys are free: self-signup at ${base}/signup.`,
    supportedInterfaces: [
      {
        url: `${base}${A2A_ENDPOINT_PATH}`,
        protocolBinding: "JSONRPC",
        protocolVersion: A2A_PROTOCOL_VERSION,
      },
    ],
    provider: { organization: "HojinCheck", url: base },
    version: APP_VERSION,
    documentationUrl: `${base}/docs/en`,
    capabilities: {
      // 実装済み機能のみ宣言（裁定1・P-019）: 同期の直接Message応答のみを提供する
      streaming: false,
      pushNotifications: false,
      extendedAgentCard: false,
    },
    securitySchemes: {
      apiKey: {
        apiKeySecurityScheme: {
          description: `API key in the X-Api-Key header. Get a free key at ${base}/signup.`,
          location: "header",
          name: "X-Api-Key",
        },
      },
      bearer: {
        httpAuthSecurityScheme: {
          description: "The same API key as a bearer token in the Authorization header.",
          scheme: "Bearer",
        },
      },
    },
    securityRequirements: [
      { schemes: { apiKey: { list: [] } } },
      { schemes: { bearer: { list: [] } } },
    ],
    defaultInputModes: JSON_MODES,
    defaultOutputModes: JSON_MODES,
    skills: buildSkills(),
  };
}
