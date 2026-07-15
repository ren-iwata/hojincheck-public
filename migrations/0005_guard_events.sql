-- 異常時の自動防御（T-403）: 発動・延長・解除の監査記録（運用の異常台帳へ転記）
CREATE TABLE guard_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  occurred_at TEXT NOT NULL,
  -- 'activate'（新規発動）| 'extend'（発動中の再トリガ＝期限延長）| 'release'（解除）
  action TEXT NOT NULL,
  -- 'harden'（段階①レート制限自動強化）| 'signup_close'（段階②SIGNUP自動閉鎖）
  stage TEXT NOT NULL,
  -- 発動起因の指標（release・手動操作時は NULL 可）
  metric TEXT,
  observed INTEGER,
  threshold INTEGER,
  window_start TEXT,
  until TEXT,
  note TEXT
);
CREATE INDEX idx_guard_events_occurred ON guard_events (occurred_at);
