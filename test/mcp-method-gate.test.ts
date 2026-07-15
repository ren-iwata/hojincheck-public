// MCP メソッド別 認証ゲートの単体テスト（T-304・Q-002=A）
import { describe, expect, it } from "vitest";
import { mcpRequiresAuth } from "../src/mcp/method_gate";

describe("mcpRequiresAuth", () => {
  it("discovery/handshake系は認証不要（false）", () => {
    for (const method of [
      "initialize",
      "notifications/initialized",
      "ping",
      "tools/list",
      "prompts/list",
      "resources/list",
      "resources/templates/list",
    ]) {
      expect(mcpRequiresAuth({ jsonrpc: "2.0", id: 1, method })).toBe(false);
    }
  });

  it("tools/call は認証必須（true）", () => {
    expect(mcpRequiresAuth({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {} })).toBe(true);
  });

  it("未知メソッド・特権メソッドは安全側で認証必須（true）", () => {
    expect(mcpRequiresAuth({ jsonrpc: "2.0", id: 1, method: "resources/read" })).toBe(true);
    expect(mcpRequiresAuth({ jsonrpc: "2.0", id: 1, method: "prompts/get" })).toBe(true);
    expect(mcpRequiresAuth({ jsonrpc: "2.0", id: 1, method: "some/unknown" })).toBe(true);
  });

  it("バッチ: 1件でも特権メソッドを含めば認証必須", () => {
    expect(
      mcpRequiresAuth([
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: {} },
      ]),
    ).toBe(true);
  });

  it("バッチ: 全て discovery なら認証不要", () => {
    expect(
      mcpRequiresAuth([
        { jsonrpc: "2.0", id: 1, method: "initialize" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
      ]),
    ).toBe(false);
  });

  it("メソッドが読めない不正ボディは false（transport の JSON-RPC エラーへ委ねる）", () => {
    expect(mcpRequiresAuth(undefined)).toBe(false);
    expect(mcpRequiresAuth({})).toBe(false);
    expect(mcpRequiresAuth("garbage")).toBe(false);
    expect(mcpRequiresAuth({ jsonrpc: "2.0", id: 1, method: 123 })).toBe(false);
  });
});
