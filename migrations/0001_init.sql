-- APIキー（NFR-004: ハッシュのみ保存。平文は発行時に一度だけ表示）
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  tier TEXT NOT NULL DEFAULT 'free',
  label TEXT,
  created_at TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0
);

-- 使用量計測（REQ-009。dateはJST日付 YYYY-MM-DD）
CREATE TABLE IF NOT EXISTS daily_usage (
  key_id TEXT NOT NULL,
  date TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key_id, date)
);

-- 週次アクティブキー集計（KPI。week_startはJST月曜日）
CREATE TABLE IF NOT EXISTS weekly_stats (
  week_start TEXT PRIMARY KEY,
  active_keys INTEGER NOT NULL,
  computed_at TEXT NOT NULL
);
