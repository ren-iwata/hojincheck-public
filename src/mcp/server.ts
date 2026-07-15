// MCPサーバー組み立て（Streamable HTTP・ステートレス運用）
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SourceCache } from "../core/cache";
import { toErrEnvelope } from "../core/envelope";
import { TOOLS } from "../core/registry";
import type { Env } from "../env";
import { APP_NAME, APP_VERSION } from "../version";

export function buildMcpServer(env: Env, keyId?: string): McpServer {
  const server = new McpServer({ name: APP_NAME, version: APP_VERSION });
  const cache = new SourceCache(env.CACHE);
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      { title: tool.title, description: tool.description, inputSchema: tool.inputShape },
      async (args: Record<string, unknown>) => {
        try {
          const envelope = await tool.handler(args as never, {
            env,
            cache,
            now: new Date(),
            keyId,
          });
          return { content: [{ type: "text" as const, text: JSON.stringify(envelope) }] };
        } catch (e) {
          return {
            content: [{ type: "text" as const, text: JSON.stringify(toErrEnvelope(e)) }],
            isError: true,
          };
        }
      },
    );
  }
  return server;
}
