-- 無料キー自己申込ログ（T-204・濫用ガード用）。D-041。
-- 生のメール/IPは保存しない（プライバシー最小化）: メール=正規化後のSHA-256、IP=SHA-256のみ。
-- 生メールは運用者の利用者識別メモとして api_keys.label にのみ保持する（発行キーの識別用）。
CREATE TABLE IF NOT EXISTS signup_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email_hash TEXT NOT NULL,   -- 正規化メールのSHA-256（メール単位の発行数制限）
  ip_hash TEXT NOT NULL,      -- 申込元IPのSHA-256（IP単位のクールダウン・日次上限）
  key_id TEXT NOT NULL,       -- 発行したキーID（api_keys.id）
  purpose TEXT,               -- 利用目的（任意・切り詰め。自由文）
  created_at TEXT NOT NULL    -- 発行日時（ISO8601 UTC）
);
CREATE INDEX IF NOT EXISTS idx_signup_log_email ON signup_log (email_hash, created_at);
CREATE INDEX IF NOT EXISTS idx_signup_log_ip ON signup_log (ip_hash, created_at);
