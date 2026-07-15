-- キーの無効化日を保持（T-105・棚卸し表示用）。既存行はNULL（＝有効）。
ALTER TABLE api_keys ADD COLUMN disabled_at TEXT;
