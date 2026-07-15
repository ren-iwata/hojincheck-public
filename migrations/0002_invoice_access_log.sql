-- インボイス公表APIアクセスログ（国税庁 利用手続 項番2.6=利用者把握・苦情対応義務。NTA表明②・設計拘束1）
-- 記録するのは要求系メタのみ: 利用日時・APIキーID・ツール名・照会された登録番号・応答区分・取得件数。
-- 公表情報の内容（氏名又は名称等）は一切記録しない。照会された登録番号は「照会したもの＝クエリ」であり内容ではない。
CREATE TABLE IF NOT EXISTS invoice_access_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  accessed_at TEXT NOT NULL,          -- 利用日時（ISO8601 UTC）
  key_id TEXT NOT NULL,               -- APIキーID
  tool_name TEXT NOT NULL,            -- ツール名
  registration_number TEXT NOT NULL,  -- 照会された登録番号（T+13桁。氏名等の内容は含まない）
  response_class TEXT NOT NULL,       -- 応答区分（active/revoked/expired/not_registered）
  record_count INTEGER NOT NULL       -- 取得件数
);
-- キー単位の追跡（利用者把握・苦情対応）と登録番号単位の追跡を成立させるインデックス
CREATE INDEX IF NOT EXISTS idx_invoice_access_log_key ON invoice_access_log (key_id, accessed_at);
CREATE INDEX IF NOT EXISTS idx_invoice_access_log_regnum ON invoice_access_log (registration_number);
