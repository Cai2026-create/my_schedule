-- 001_init.sql — 初始表结构
-- 约定：时间统一为 epoch 毫秒整数；布尔用 0/1；删除一律软删除。

PRAGMA user_version = 1;

CREATE TABLE IF NOT EXISTS events (
  id           TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  start_at     INTEGER NOT NULL,
  end_at       INTEGER,
  important    INTEGER NOT NULL DEFAULT 0 CHECK (important IN (0, 1)),
  status       TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'done')),
  completed_at INTEGER,
  deleted_at   INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_start ON events (start_at);
CREATE INDEX IF NOT EXISTS idx_events_status ON events (status, deleted_at);
CREATE INDEX IF NOT EXISTS idx_events_completed ON events (completed_at)
  WHERE completed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_events_deleted ON events (deleted_at)
  WHERE deleted_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS reminders (
  id             TEXT PRIMARY KEY,
  event_id       TEXT NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('relative', 'absolute')),
  offset_minutes INTEGER,
  day_offset     INTEGER,
  time_of_day    TEXT,
  fire_at        INTEGER NOT NULL,
  fired_at       INTEGER,
  missed         INTEGER NOT NULL DEFAULT 0 CHECK (missed IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders (fired_at, fire_at);
CREATE INDEX IF NOT EXISTS idx_reminders_event ON reminders (event_id);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
