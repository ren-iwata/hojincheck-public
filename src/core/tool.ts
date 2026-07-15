// ツール定義の共通インターフェース（D-016: 一度定義すればMCPとREST両面へ露出される）
import type { objectOutputType, ZodRawShape, ZodTypeAny } from "zod";
import type { Env } from "../env";
import type { SourceCache } from "./cache";
import type { OkEnvelope } from "./envelope";

export interface ToolContext {
  env: Env;
  cache: SourceCache;
  now: Date;
  /** 認証済みAPIキーID（REST/MCP経路で設定）。アクセスログ記録に使用。直接呼び出し時はundefined */
  keyId?: string;
}

export interface ToolDef<Shape extends ZodRawShape = ZodRawShape, Out = unknown> {
  name: string;
  title: string;
  description: string;
  inputShape: Shape;
  handler: (
    input: objectOutputType<Shape, ZodTypeAny>,
    ctx: ToolContext,
  ) => Promise<OkEnvelope<Out>>;
}

export function defineTool<Shape extends ZodRawShape, Out>(
  def: ToolDef<Shape, Out>,
): ToolDef<Shape, Out> {
  return def;
}
