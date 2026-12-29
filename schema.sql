-- Hapzo Schema for MySQL 8.0
-- Applied automatically on every boot by server.js's initializeDatabase()
-- (see db.js for how CREATE INDEX idempotency is handled — MySQL has no
-- "IF NOT EXISTS" for indexes, unlike CREATE TABLE/ALTER TABLE ADD COLUMN/
-- DROP TRIGGER, which all support it directly in 8.0).
--
-- All UUID primary/foreign keys are CHAR(36), generated application-side
-- (uuidv4()) before insert — MySQL has no gen_random_uuid()-style column
-- default, so every INSERT must supply its own id.

-- ─── USERS ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id              CHAR(36)    PRIMARY KEY,
  email           VARCHAR(255) UNIQUE NOT NULL,
  username        VARCHAR(255) UNIQUE NOT NULL,
  password_hash   TEXT        NOT NULL,
  otp             TEXT,
  otp_expires_at  DATETIME,
  created_at      DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ─── PROFILES ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS profiles (
  id                   CHAR(36)    PRIMARY KEY,
  user_id              CHAR(36)    UNIQUE NOT NULL,
  email                TEXT,
  username             TEXT,
  phone_number         TEXT,
  first_name           TEXT,
  last_name            TEXT,
  gender               TEXT,
  birth_date           TEXT,
  ethnicity            TEXT,
  relationship_status  TEXT,
  occupation           TEXT,
  bio                  TEXT,
  location             TEXT,
  height               TEXT,
  weight               TEXT,
  profile_picture      TEXT,
  cover_picture        TEXT,
  created_at           DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at           DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS phone_number TEXT;
-- Account-level chat defaults (Settings screen) — applied to NEW
-- conversations only, never retroactively to existing ones.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS default_chat_theme_index INT NOT NULL DEFAULT 0;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS default_disappearing VARCHAR(32) NOT NULL DEFAULT 'off';
-- NULL = off. A conversation whose last message is older than this many
-- days gets auto-hidden from the chat list (same hidden_at mechanism as
-- manually deleting a chat) — swept client-side on chat-list load.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS auto_delete_chats_after_days INT;

-- ─── FOLLOWS ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS user_follows (
  follower_id   CHAR(36)    NOT NULL,
  following_id  CHAR(36)    NOT NULL,
  created_at    DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (follower_id, following_id),
  FOREIGN KEY (follower_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (following_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ─── POSTS ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS posts (
  id                CHAR(36)    PRIMARY KEY,
  sender_id         CHAR(36)    NOT NULL,
  sender_username   TEXT,
  sender_name       TEXT,
  post_format       VARCHAR(32) NOT NULL,
  text_content      MEDIUMTEXT,
  background_color  TEXT,
  image_content     TEXT,
  audio_content      TEXT,
  video_content     TEXT,
  is_reply          BOOLEAN     NOT NULL DEFAULT FALSE,
  previous_post_id  CHAR(36),
  repost_of         CHAR(36),
  is_published      BOOLEAN     NOT NULL DEFAULT TRUE,
  scheduled_at      DATETIME,
  share_count       INT         NOT NULL DEFAULT 0,
  like_count        INT         NOT NULL DEFAULT 0,
  created_at        DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (previous_post_id) REFERENCES posts(id) ON DELETE CASCADE,
  FOREIGN KEY (repost_of) REFERENCES posts(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- A reply's previous_post_id always points at the ORIGINAL post (so a flat
-- "all comments on this post" query stays a single simple WHERE), but that
-- alone can't say which specific comment it's threaded under — every reply
-- rendered as its own flat top-level comment instead of nesting. NULL means
-- "a top-level comment on the post itself", same as before this column
-- existed.
ALTER TABLE posts ADD COLUMN IF NOT EXISTS parent_comment_id CHAR(36);
-- Trending admin controls — deliberately separate from like_count/share_count
-- (real engagement) so "Boost"/"Remove" never falsifies those numbers.
ALTER TABLE posts ADD COLUMN IF NOT EXISTS trending_boost    INT     NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS trending_excluded BOOLEAN NOT NULL DEFAULT FALSE;
-- Tagging a friend in a post (distinct from @mentions in the text itself).
ALTER TABLE posts ADD COLUMN IF NOT EXISTS tagged_user_id CHAR(36);

-- ─── MEDIA FILES ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS media_files (
  id          CHAR(36)    PRIMARY KEY,
  post_id     CHAR(36)    NOT NULL,
  media_type  VARCHAR(32) NOT NULL,
  image_file  TEXT,
  audio_file  TEXT,
  video_file  TEXT,
  created_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ─── REACTIONS ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS post_reactions (
  id          CHAR(36)    PRIMARY KEY,
  post_id     CHAR(36)    NOT NULL,
  user_id     CHAR(36)    NOT NULL,
  reaction    VARCHAR(64) NOT NULL,
  created_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_reactions_post_user (post_id, user_id),
  FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ─── NOTIFICATIONS ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS notifications (
  id          CHAR(36)    PRIMARY KEY,
  user_id     CHAR(36)    NOT NULL,
  type        TEXT,
  payload     JSON        NOT NULL,
  read_at     DATETIME,
  created_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS read_at DATETIME;

-- ─── CONVERSATIONS ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS conversations (
  id          CHAR(36)    PRIMARY KEY,
  created_by  CHAR(36)    NOT NULL,
  created_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS conversation_participants (
  conversation_id  CHAR(36)    NOT NULL,
  user_id          CHAR(36)    NOT NULL,
  created_at       DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (conversation_id, user_id),
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ─── MESSAGES ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS messages (
  id                          CHAR(36)    PRIMARY KEY,
  conversation_id             CHAR(36)    NOT NULL,
  sender_id                   CHAR(36)    NOT NULL,
  message_type                VARCHAR(32) NOT NULL DEFAULT 'text',
  text_content                MEDIUMTEXT,
  media_url                   TEXT,
  is_reply                    BOOLEAN     NOT NULL DEFAULT FALSE,
  previous_message_id         CHAR(36),
  previous_message_content    TEXT,
  previous_message_sender_id  CHAR(36),
  status                      VARCHAR(32) NOT NULL DEFAULT 'sent',
  edited_at                   DATETIME,
  created_at                  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at                  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
  FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (previous_message_id) REFERENCES messages(id) ON DELETE SET NULL,
  FOREIGN KEY (previous_message_sender_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited_at DATETIME;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP;
-- Set on system-generated 'post_share' messages ("X uploaded a picture"),
-- pointing at the post to open when the user taps "View" in the chat.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS related_post_id CHAR(36);
-- View-once media (WhatsApp-style): once the recipient opens it,
-- view_once_consumed_at is stamped and the media_url stops being served.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS view_once BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS view_once_consumed_at DATETIME;
-- Disappearing messages: set at send time from the sender's "Disappearing
-- Messages" chat setting; once past, GET /messages simply stops returning it.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS disappear_at DATETIME;
-- Multi-reply (WhatsApp-style "reply to up to 2 messages at once"): the
-- first quote still uses the original previous_message_* columns above,
-- this is only the optional second one.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS previous_message_id_2 CHAR(36);
ALTER TABLE messages ADD COLUMN IF NOT EXISTS previous_message_content_2 TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS previous_message_sender_id_2 CHAR(36);
-- Grouped multi-photo album (WhatsApp-style "send as one message, N
-- photos") — stored as a JSON array of URLs (MySQL has no native array
-- type, unlike Postgres's TEXT[]).
ALTER TABLE messages ADD COLUMN IF NOT EXISTS media_urls JSON;

-- ─── MESSAGE READS (per-user) ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS message_reads (
  message_id  CHAR(36)    NOT NULL,
  user_id     CHAR(36)    NOT NULL,
  read_at     DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (message_id, user_id),
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ─── CONVERSATION USER SETTINGS (pin/mute/mode/theme) ────────────────────────
CREATE TABLE IF NOT EXISTS conversation_user_settings (
  conversation_id     CHAR(36)    NOT NULL,
  user_id             CHAR(36)    NOT NULL,
  pinned              BOOLEAN     NOT NULL DEFAULT FALSE,
  muted               BOOLEAN     NOT NULL DEFAULT FALSE,
  chat_mode           VARCHAR(32) NOT NULL DEFAULT 'mixed',
  disappearing        VARCHAR(32) NOT NULL DEFAULT 'off',
  auto_clear_enabled  BOOLEAN     NOT NULL DEFAULT FALSE,
  auto_clear_start    TEXT,
  auto_clear_end      TEXT,
  -- Stamped when auto_clear_enabled flips to true, cleared when it flips
  -- back to false — the sweep only ever considers messages sent after this.
  auto_clear_enabled_at DATETIME,
  theme_index         INT         NOT NULL DEFAULT 0,
  notification_tone   TEXT,
  created_at          DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (conversation_id, user_id),
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
ALTER TABLE conversation_user_settings ADD COLUMN IF NOT EXISTS auto_clear_enabled_at DATETIME;
-- "Delete chat" (per-user, like WhatsApp) — hides it from this user's list
-- until a newer message arrives; never touches the other participant's copy
-- or the messages themselves. See GET / and DELETE /:convId below.
ALTER TABLE conversation_user_settings ADD COLUMN IF NOT EXISTS hidden_at DATETIME;

-- ─── HASHTAGS + MENTIONS ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS hashtags (
  tag         VARCHAR(191) PRIMARY KEY,
  usage_count INT         NOT NULL DEFAULT 0,
  created_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS post_hashtags (
  post_id  CHAR(36)     NOT NULL,
  tag      VARCHAR(191) NOT NULL,
  PRIMARY KEY (post_id, tag),
  FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
  FOREIGN KEY (tag) REFERENCES hashtags(tag) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS post_mentions (
  post_id            CHAR(36) NOT NULL,
  mentioned_user_id  CHAR(36) NOT NULL,
  mentioned_username TEXT,
  PRIMARY KEY (post_id, mentioned_user_id),
  FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
  FOREIGN KEY (mentioned_user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- One row per (post, viewer) so re-viewing your own feed doesn't inflate the
-- count — view_count on posts is how many *distinct people* saw it.
CREATE TABLE IF NOT EXISTS post_views (
  post_id    CHAR(36)    NOT NULL,
  user_id    CHAR(36)    NOT NULL,
  created_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (post_id, user_id),
  FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

ALTER TABLE posts ADD COLUMN IF NOT EXISTS view_count INT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS post_bookmarks (
  post_id    CHAR(36)    NOT NULL,
  user_id    CHAR(36)    NOT NULL,
  created_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (post_id, user_id),
  FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ─── STICKERS (chat) ──────────────────────────────────────────────────────────
-- User-created only for now (cropped from a photo, client-side, no server
-- processing) — no shared/default packs yet, just each user's own stickers,
-- persisted so they survive app reinstalls/new devices instead of living
-- only in local storage.
CREATE TABLE IF NOT EXISTS stickers (
  id          CHAR(36)    PRIMARY KEY,
  user_id     CHAR(36)    NOT NULL,
  image_url   TEXT        NOT NULL,
  created_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Sharing a sticker submits it for admin approval (is_shared=TRUE,
-- approved=FALSE) before it appears in anyone else's public feed — the
-- safety stopgap for user-submitted public images until real content
-- scanning is wired up.
ALTER TABLE stickers ADD COLUMN IF NOT EXISTS is_shared  BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE stickers ADD COLUMN IF NOT EXISTS approved   BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE stickers ADD COLUMN IF NOT EXISTS is_blurred BOOLEAN NOT NULL DEFAULT FALSE;

-- Per-viewer hide for a shared sticker — like a muted word, this only
-- removes it from this one viewer's public feed, never deletes it or
-- affects anyone else, and never affects stickers already sent in chats.
CREATE TABLE IF NOT EXISTS sticker_hides (
  sticker_id CHAR(36)    NOT NULL,
  user_id    CHAR(36)    NOT NULL,
  created_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (sticker_id, user_id),
  FOREIGN KEY (sticker_id) REFERENCES stickers(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- "Delete" on a message you didn't send only removes it from your own
-- view ("delete for me") — the sender is the only one who can delete a
-- message for everyone (see DELETE /conversations/:id/messages/:id,
-- sender-only). Same per-viewer-hide pattern as sticker_hides.
CREATE TABLE IF NOT EXISTS message_hides (
  message_id CHAR(36)    NOT NULL,
  user_id    CHAR(36)    NOT NULL,
  created_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (message_id, user_id),
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ─── CUSTOM EMOJIS (chat) ─────────────────────────────────────────────────────
-- Admin-managed library replacing the old hardcoded bundled-asset list, so
-- new emojis can be added/renamed/blurred/removed without an app release.
CREATE TABLE IF NOT EXISTS emojis (
  id          CHAR(36)    PRIMARY KEY,
  name        VARCHAR(191) UNIQUE NOT NULL,
  image_url   TEXT        NOT NULL,
  is_blurred  BOOLEAN     NOT NULL DEFAULT FALSE,
  created_by  CHAR(36),
  created_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 'chat' = general inline/composer emoji library. 'comment' = the comment
-- composer's own separate library. 'reaction' = the curated set shown in
-- the comment/post reaction picker — capped at 6 (enforced in
-- routes/admin.js, not here) so it stays a fixed, scannable row like
-- Facebook's reaction bar, admin-swappable instead of hardcoded.
ALTER TABLE emojis ADD COLUMN IF NOT EXISTS category VARCHAR(32) NOT NULL DEFAULT 'chat';

-- ─── EVENTS (Discover/Explore "Events" tab) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS events (
  id                    CHAR(36)    PRIMARY KEY,
  host_id               CHAR(36)    NOT NULL,
  title                 TEXT        NOT NULL,
  category              VARCHAR(64) NOT NULL DEFAULT 'Other',
  area_name             TEXT        NOT NULL,
  guests_limit          INT,
  is_guest_list_public  BOOLEAN     NOT NULL DEFAULT TRUE,
  closes_at             DATETIME,
  expires_at            DATETIME,
  cancelled_at          DATETIME,
  created_at            DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at            DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (host_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS event_attendees (
  event_id   CHAR(36)    NOT NULL,
  user_id    CHAR(36)    NOT NULL,
  joined_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (event_id, user_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS event_ratings (
  event_id   CHAR(36)    NOT NULL,
  user_id    CHAR(36)    NOT NULL,
  rating     INT         NOT NULL,
  created_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (event_id, user_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT chk_event_rating CHECK (rating BETWEEN 1 AND 5)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS event_reports (
  id         CHAR(36)    PRIMARY KEY,
  event_id   CHAR(36)    NOT NULL,
  user_id    CHAR(36)    NOT NULL,
  reason     TEXT        NOT NULL,
  created_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Post-event discussion thread — only opens once the event has actually
-- ended (expires_at passed, not cancelled) and closes again 3 days later;
-- enforced in routes/events.js, this table just stores whatever lands while
-- the window's open.
CREATE TABLE IF NOT EXISTS event_comments (
  id            CHAR(36)    PRIMARY KEY,
  event_id      CHAR(36)    NOT NULL,
  user_id       CHAR(36)    NOT NULL,
  text_content  MEDIUMTEXT,
  image_content TEXT,
  audio_content TEXT,
  video_content TEXT,
  created_at    DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ─── ADMIN / MODERATION ─────────────────────────────────────────────────────
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin      BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_banned     BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_at     DATETIME;
ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_reason TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ban_expires_at DATETIME; -- NULL = permanent (or not banned)
ALTER TABLE users ADD COLUMN IF NOT EXISTS warnings_count INT NOT NULL DEFAULT 0;
-- Additive RBAC — every existing is_admin=true account defaults to 'master'
-- with every permission on, so nothing that already works loses access.
ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_role VARCHAR(32); -- 'master' | 'staff' | 'auditor', NULL for non-admins
ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_permissions JSON;
UPDATE users SET admin_role = 'master' WHERE is_admin = TRUE AND admin_role IS NULL;
UPDATE users SET admin_permissions = JSON_OBJECT(
  'dashboardView', TRUE,
  'reportsView', TRUE, 'reportsIgnore', TRUE, 'reportsWarn', TRUE, 'reportsDelete', TRUE,
  'usersView', TRUE, 'usersWarn', TRUE, 'usersSuspend', TRUE, 'usersBan', TRUE, 'usersLiftBan', TRUE,
  'contentView', TRUE, 'contentDelete', TRUE,
  'trendingView', TRUE, 'trendingBoost', TRUE, 'trendingRemove', TRUE,
  'callsView', TRUE, 'callsEnd', TRUE, 'callsRestrict', TRUE,
  'settingsView', TRUE, 'settingsEdit', TRUE,
  'appealsView', TRUE, 'appealsApprove', TRUE, 'appealsDeny', TRUE,
  'staffManage', TRUE
) WHERE is_admin = TRUE AND (admin_permissions IS NULL OR admin_permissions = JSON_OBJECT());

-- Random-call safety flags (Discover match queue enforces these live —
-- see realtime/presence.js discover_join)
ALTER TABLE users ADD COLUMN IF NOT EXISTS calls_restricted BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS calls_watched    BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS appeals (
  id               CHAR(36)    PRIMARY KEY,
  user_id          CHAR(36)    NOT NULL,
  violation_type   TEXT,
  original_action  TEXT,
  message          MEDIUMTEXT  NOT NULL,
  status           VARCHAR(32) NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'denied'
  reviewed_by      CHAR(36),
  reviewed_at      DATETIME,
  review_notes     TEXT,
  created_at       DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS banned_words (
  id          CHAR(36)    PRIMARY KEY,
  word        VARCHAR(191) UNIQUE NOT NULL,
  created_by  CHAR(36),
  created_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS violation_rules (
  id          CHAR(36)    PRIMARY KEY,
  name        TEXT        NOT NULL,
  pattern     TEXT        NOT NULL, -- regex, matched against post text_content
  action      VARCHAR(32) NOT NULL DEFAULT 'Auto-flag', -- 'Auto-flag' | 'Auto-delete' | 'Review Required'
  strikes     INT         NOT NULL DEFAULT 1,
  enabled     BOOLEAN     NOT NULL DEFAULT TRUE,
  created_by  CHAR(36),
  created_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS app_settings (
  `key`       VARCHAR(191) PRIMARY KEY,
  value       JSON        NOT NULL,
  updated_by  CHAR(36),
  updated_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id           BIGINT      PRIMARY KEY AUTO_INCREMENT,
  actor_id     CHAR(36),
  actor_name   TEXT,
  action       TEXT        NOT NULL,
  target_type  TEXT,
  target_id    TEXT,
  meta         JSON,
  created_at   DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Generic report against a post, user, or message — target_id is
-- intentionally not a foreign key since it points at whichever table
-- target_type names (a post being reported doesn't reference the same
-- table a reported user would).
CREATE TABLE IF NOT EXISTS content_reports (
  id            CHAR(36)    PRIMARY KEY,
  reporter_id   CHAR(36)    NOT NULL,
  target_type   VARCHAR(32) NOT NULL, -- 'post' | 'user' | 'message' | 'sticker' | 'event' | 'call'
  target_id     CHAR(36)    NOT NULL,
  content_type  TEXT,                 -- 'image' | 'video' | 'text' | 'audio' | 'other' — snapshotted at report time for the Reports-by-type breakdown
  reason        VARCHAR(32) NOT NULL, -- 'spam' | 'harassment' | 'nudity' | 'hate_speech' | 'violence' | 'other'
  details       TEXT,
  status        VARCHAR(32) NOT NULL DEFAULT 'pending', -- 'pending' | 'under_review' | 'resolved' | 'dismissed'
  resolved_by   CHAR(36),
  resolved_at   DATETIME,
  created_at    DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (reporter_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (resolved_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Call history — the WebRTC signaling in realtime/presence.js was previously
-- 100% ephemeral (nothing persisted), so an admin dashboard had no real data
-- to show for calls at all. Logged from that same relay on offer/answer/end.
CREATE TABLE IF NOT EXISTS calls (
  id           CHAR(36)    PRIMARY KEY,
  caller_id    CHAR(36)    NOT NULL,
  callee_id    CHAR(36),
  call_type    VARCHAR(16) NOT NULL DEFAULT 'voice', -- 'voice' | 'video'
  is_discover  BOOLEAN     NOT NULL DEFAULT FALSE,
  status       VARCHAR(32) NOT NULL DEFAULT 'ringing', -- 'ringing' | 'active' | 'ended' | 'rejected' | 'unavailable'
  started_at   DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  connected_at DATETIME,
  ended_at     DATETIME,
  FOREIGN KEY (caller_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (callee_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

ALTER TABLE calls ADD COLUMN IF NOT EXISTS end_reason        TEXT;       -- 'user_hangup' | 'admin_action' | 'age_protection'
ALTER TABLE calls ADD COLUMN IF NOT EXISTS ended_by          CHAR(36);
ALTER TABLE calls ADD COLUMN IF NOT EXISTS reports_count     INT NOT NULL DEFAULT 0;
-- Real ages computed from profiles.birth_date at call time — this is what
-- actually powers the age-safety alert, not a placeholder.
ALTER TABLE calls ADD COLUMN IF NOT EXISTS caller_age        INT;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS callee_age        INT;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS age_alert         BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS age_alert_reason  TEXT;

-- ─── UPDATED_AT TRIGGERS ──────────────────────────────────────────────────────
-- MySQL triggers set NEW.updated_at directly — no separate function needed,
-- unlike Postgres's set_updated_at() + per-table trigger pattern.
DROP TRIGGER IF EXISTS users_upd;
CREATE TRIGGER users_upd BEFORE UPDATE ON users FOR EACH ROW SET NEW.updated_at = CURRENT_TIMESTAMP;
DROP TRIGGER IF EXISTS profiles_upd;
CREATE TRIGGER profiles_upd BEFORE UPDATE ON profiles FOR EACH ROW SET NEW.updated_at = CURRENT_TIMESTAMP;
DROP TRIGGER IF EXISTS posts_upd;
CREATE TRIGGER posts_upd BEFORE UPDATE ON posts FOR EACH ROW SET NEW.updated_at = CURRENT_TIMESTAMP;
DROP TRIGGER IF EXISTS media_upd;
CREATE TRIGGER media_upd BEFORE UPDATE ON media_files FOR EACH ROW SET NEW.updated_at = CURRENT_TIMESTAMP;
DROP TRIGGER IF EXISTS messages_upd;
CREATE TRIGGER messages_upd BEFORE UPDATE ON messages FOR EACH ROW SET NEW.updated_at = CURRENT_TIMESTAMP;
DROP TRIGGER IF EXISTS hashtags_upd;
CREATE TRIGGER hashtags_upd BEFORE UPDATE ON hashtags FOR EACH ROW SET NEW.updated_at = CURRENT_TIMESTAMP;

-- ─── MEDIA BLOBS ──────────────────────────────────────────────────────────────
-- Stopgap direct-to-database file storage (images/video/audio/documents),
-- replacing Cloudinary for now since no account for that was available.
-- Every byte uploaded lives in this table from here on — fine for getting
-- unblocked today, but migrate to real object storage (Cloudinary/S3/R2)
-- before this is carrying real user-scale traffic.
CREATE TABLE IF NOT EXISTS media_blobs (
  id          CHAR(36)    PRIMARY KEY,
  mime_type   TEXT        NOT NULL,
  data        LONGBLOB    NOT NULL,
  size_bytes  INT         NOT NULL DEFAULT 0,
  created_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ─── INDEXES ──────────────────────────────────────────────────────────────────
-- Not individually idempotent in MySQL (no CREATE INDEX IF NOT EXISTS) —
-- db.js's schema runner executes these one at a time and ignores the
-- specific "duplicate key name" error on re-runs, same effect as Postgres's
-- IF NOT EXISTS here.
CREATE INDEX idx_posts_parent_comment ON posts(parent_comment_id);
CREATE INDEX idx_posts_sender     ON posts(sender_id);
CREATE INDEX idx_posts_created    ON posts(created_at DESC);
CREATE INDEX idx_posts_scheduled  ON posts(is_published, scheduled_at);
CREATE INDEX idx_posts_repost_of  ON posts(repost_of);
CREATE INDEX idx_media_post       ON media_files(post_id);
CREATE INDEX idx_reactions_post   ON post_reactions(post_id);
CREATE INDEX idx_follows_follower ON user_follows(follower_id);
CREATE INDEX idx_follows_following ON user_follows(following_id);
CREATE INDEX idx_cp_user          ON conversation_participants(user_id);
CREATE INDEX idx_messages_conv    ON messages(conversation_id, created_at DESC);
CREATE INDEX idx_message_reads_user ON message_reads(user_id, read_at DESC);
CREATE INDEX idx_hashtags_usage   ON hashtags(usage_count DESC, updated_at DESC);
CREATE INDEX idx_post_hashtags_tag ON post_hashtags(tag);
CREATE INDEX idx_notif_user       ON notifications(user_id, created_at DESC);
CREATE INDEX idx_bookmarks_user   ON post_bookmarks(user_id, created_at DESC);
CREATE INDEX idx_stickers_user    ON stickers(user_id, created_at DESC);
CREATE INDEX idx_stickers_shared  ON stickers(is_shared, approved, created_at DESC);
CREATE INDEX idx_emojis_name      ON emojis(name);
CREATE INDEX idx_emojis_category  ON emojis(category);
CREATE INDEX idx_events_created   ON events(created_at DESC);
CREATE INDEX idx_events_host      ON events(host_id);
CREATE INDEX idx_event_attendees_user ON event_attendees(user_id);
CREATE INDEX idx_event_comments_event ON event_comments(event_id, created_at ASC);
CREATE INDEX idx_reports_status   ON content_reports(status, created_at DESC);
CREATE INDEX idx_reports_target   ON content_reports(target_type, target_id);
CREATE INDEX idx_calls_started    ON calls(started_at DESC);
CREATE INDEX idx_calls_status     ON calls(status);
CREATE INDEX idx_calls_age_alert  ON calls(age_alert);
CREATE INDEX idx_appeals_status   ON appeals(status, created_at DESC);
CREATE INDEX idx_audit_created    ON admin_audit_logs(created_at DESC);
