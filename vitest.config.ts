import { defineWorkersConfig, readD1Migrations } from "@cloudflare/vitest-pool-workers/config";

export default defineWorkersConfig(async () => {
  const migrationsDir = new URL("./migrations", import.meta.url).pathname;
  const migrations = await readD1Migrations(migrationsDir);
  return {
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
      // CJS依存（MCP SDKのajv等）をworkerd実行前に事前バンドルする
      deps: {
        optimizer: {
          ssr: {
            enabled: true,
            include: ["ajv", "@hono/mcp", "@modelcontextprotocol/sdk/server/mcp.js"],
          },
        },
      },
      poolOptions: {
        workers: {
          wrangler: { configPath: "./wrangler.jsonc" },
          miniflare: {
            // テストは上流フィクスチャモード固定（hermetic）。開発者ローカルの .dev.vars に
            // 実トークンが入っていてもテスト env へ漏れないよう空で上書きする（T-208改で顕在化）。
            bindings: {
              TEST_MIGRATIONS: migrations,
              GBIZINFO_API_TOKEN: "",
              SIGNUP_CONTACT_EMAIL: "contact@hojincheck.com",
            },
          },
        },
      },
    },
  };
});
