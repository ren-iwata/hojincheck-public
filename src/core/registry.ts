// ツールレジストリ。ここに追加すればMCP・REST両面へ露出される（D-016）
import { getCompanyProfileTool } from "../tools/get_company_profile";
import { jpCalendarTool } from "../tools/jp_calendar";
import { normalizeAddressTool } from "../tools/normalize_address";
import { resolveCompanyTool } from "../tools/resolve_company";
import { verifyCompanyTool } from "../tools/verify_company";
import { verifyInvoiceNumberTool } from "../tools/verify_invoice_number";
import type { ToolDef } from "./tool";

// 個別ツールの型パラメータを消去して一覧化する（入力検証は各アダプタがinputShapeで行う）
export const TOOLS: readonly ToolDef[] = [
  resolveCompanyTool as unknown as ToolDef,
  verifyCompanyTool as unknown as ToolDef,
  verifyInvoiceNumberTool as unknown as ToolDef,
  getCompanyProfileTool as unknown as ToolDef,
  normalizeAddressTool as unknown as ToolDef,
  jpCalendarTool as unknown as ToolDef,
];
