// MCP（/mcp）のメソッド別 認証ゲート（T-304・Q-002=A）。
// discovery/handshake 系（initialize・tools/list 等）は認証不要で公開し、
// レジストリ（Smithery 等）や各MCPクライアントのツール事前閲覧を可能にする。
// 露出するのはツール名・スキーマのみ＝既に公開の GET /v1/tools と同一情報。
// 実データにアクセスする tools/call などの特権メソッドのみ APIキー認証＋レート制限＋計測を要求する。

// 認証不要で許可する discovery/handshake メソッド。
const OPEN_MCP_METHODS: ReadonlySet<string> = new Set([
  "initialize",
  "notifications/initialized",
  "notifications/cancelled",
  "ping",
  "tools/list",
  "prompts/list",
  "resources/list",
  "resources/templates/list",
]);

function messageMethods(parsedBody: unknown): string[] {
  const messages = Array.isArray(parsedBody) ? parsedBody : [parsedBody];
  const methods: string[] = [];
  for (const msg of messages) {
    if (msg && typeof msg === "object" && "method" in msg) {
      const m = (msg as { method: unknown }).method;
      if (typeof m === "string") methods.push(m);
    }
  }
  return methods;
}

/**
 * JSON-RPC ボディ（単体またはバッチ配列）が認証を要するか判定する。
 * 1件でも OPEN 集合に無いメソッド（tools/call・resources/read・未知メソッド等）を含めば true。
 * メソッドが1つも読めない（不正ボディ）場合は false＝トランスポート側の JSON-RPC エラーに委ねる。
 */
export function mcpRequiresAuth(parsedBody: unknown): boolean {
  const methods = messageMethods(parsedBody);
  return methods.some((m) => !OPEN_MCP_METHODS.has(m));
}
