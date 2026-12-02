-- DDL THAM CHIẾU: tương đương những gì Prisma sinh ra từ prisma/gamification.prisma.
-- Dùng để chạy bộ test tích hợp trên Postgres thật khi chưa có backend/prisma của nhóm.
-- Khi đã ghép schema, hãy dùng `prisma migrate dev` làm nguồn chính thức (xem README), rồi chạy lại test tích hợp.

CREATE TABLE xp_ledger (
  id           BIGSERIAL PRIMARY KEY,
  user_id      TEXT NOT NULL,
  tenant_id    TEXT,
  class_id     TEXT,
  event_id     TEXT NOT NULL,
  reason       TEXT NOT NULL,
  points       INTEGER NOT NULL,
  ref_event_id TEXT,
  local_date   VARCHAR(10) NOT NULL,
  week_id      VARCHAR(10) NOT NULL,
  occurred_at  TIMESTAMP(3) NOT NULL,
  meta         JSONB,
  created_at   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX xp_ledger_event_id_reason_key ON xp_ledger (event_id, reason);
CREATE INDEX xp_ledger_user_id_local_date_idx ON xp_ledger (user_id, local_date);
CREATE INDEX xp_ledger_user_id_week_id_idx ON xp_ledger (user_id, week_id);
CREATE INDEX xp_ledger_ref_event_id_idx ON xp_ledger (ref_event_id);

CREATE TABLE gamification_processed_events (
  consumer     TEXT NOT NULL,
  event_id     TEXT NOT NULL,
  processed_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (consumer, event_id)
);

CREATE TABLE daily_activity (
  user_id    TEXT NOT NULL,
  local_date VARCHAR(10) NOT NULL,
  xp         INTEGER NOT NULL DEFAULT 0,
  sessions   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, local_date)
);

CREATE TABLE streaks (
  user_id          TEXT PRIMARY KEY,
  "current"        INTEGER NOT NULL DEFAULT 0,
  longest          INTEGER NOT NULL DEFAULT 0,
  last_date        VARCHAR(10),
  freeze_used_week VARCHAR(10)
);

CREATE TABLE badge_unlocks (
  user_id     TEXT NOT NULL,
  badge_id    TEXT NOT NULL,
  unlocked_at TIMESTAMP(3) NOT NULL,
  PRIMARY KEY (user_id, badge_id)
);

CREATE TABLE quests (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  local_date   VARCHAR(10) NOT NULL,
  slot         INTEGER NOT NULL,
  type         TEXT NOT NULL,
  params       JSONB NOT NULL,
  text         TEXT NOT NULL,
  target       INTEGER NOT NULL,
  progress     INTEGER NOT NULL DEFAULT 0,
  reward       INTEGER NOT NULL,
  completed_at TIMESTAMP(3),
  rewarded_at  TIMESTAMP(3)
);
CREATE UNIQUE INDEX quests_user_id_local_date_slot_key ON quests (user_id, local_date, slot);

CREATE TABLE notifications (
  id         BIGSERIAL PRIMARY KEY,
  user_id    TEXT NOT NULL,
  local_date VARCHAR(10) NOT NULL,
  type       TEXT NOT NULL,
  payload    JSONB,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX notifications_user_id_local_date_key ON notifications (user_id, local_date);

CREATE TABLE gamification_profiles (
  user_id         TEXT PRIMARY KEY,
  timezone        TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  nickname        TEXT,
  hidden          BOOLEAN NOT NULL DEFAULT false,
  streak_reminder BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE last_wrong (
  user_id     TEXT NOT NULL,
  question_id TEXT NOT NULL,
  PRIMARY KEY (user_id, question_id)
);

CREATE TABLE gamification_user_stats (
  user_id            TEXT PRIMARY KEY,
  sessions_completed INTEGER NOT NULL DEFAULT 0,
  perfect_sessions   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE mastered_kc (
  user_id TEXT NOT NULL,
  kc_id   TEXT NOT NULL,
  PRIMARY KEY (user_id, kc_id)
);

CREATE TABLE weak_kc (
  user_id TEXT NOT NULL,
  kc_id   TEXT NOT NULL,
  name    TEXT,
  mastery DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (user_id, kc_id)
);

CREATE TABLE weak_phonemes (
  user_id  TEXT PRIMARY KEY,
  phonemes JSONB NOT NULL
);

CREATE TABLE pron_state (
  user_id   TEXT PRIMARY KEY,
  combo     INTEGER NOT NULL DEFAULT 0,
  max_combo INTEGER NOT NULL DEFAULT 0,
  passed    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE pron_audio_hashes (
  user_id    TEXT NOT NULL,
  audio_hash TEXT NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, audio_hash)
);

CREATE TABLE pron_item_last (
  user_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  last_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, item_id)
);

CREATE TABLE leaderboard_weekly (
  week_id    VARCHAR(10) NOT NULL,
  user_id    TEXT NOT NULL,
  tenant_id  TEXT,
  class_id   TEXT,
  xp         INTEGER NOT NULL DEFAULT 0,
  reached_at BIGINT NOT NULL,
  PRIMARY KEY (week_id, user_id)
);
CREATE INDEX leaderboard_weekly_week_id_tenant_id_idx ON leaderboard_weekly (week_id, tenant_id);
CREATE INDEX leaderboard_weekly_week_id_class_id_idx ON leaderboard_weekly (week_id, class_id);

CREATE TABLE gamification_outbox (
  id           BIGSERIAL PRIMARY KEY,
  event_id     TEXT NOT NULL,
  type         TEXT NOT NULL,
  payload      JSONB NOT NULL,
  created_at   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  published_at TIMESTAMP(3)
);
CREATE UNIQUE INDEX gamification_outbox_event_id_key ON gamification_outbox (event_id);
CREATE INDEX gamification_outbox_published_at_idx ON gamification_outbox (published_at);
