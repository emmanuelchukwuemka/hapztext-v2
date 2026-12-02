-- Hapzo Schema for Neon PostgreSQL
-- Run this once in your Neon SQL Editor at console.neon.tech

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ─── USERS ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  email           TEXT        UNIQUE NOT NULL,
  username        TEXT        UNIQUE NOT NULL,
  password_hash   TEXT        NOT NULL,
  otp             TEXT,
  otp_expires_at  TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── PROFILES ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS profiles (
  id                   UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID        UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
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
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS phone_number TEXT;
-- Account-level chat defaults (Settings screen) — applied to NEW
-- conversations only, never retroactively to existing ones.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS default_chat_theme_index INT NOT NULL DEFAULT 0;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS default_disappearing TEXT NOT NULL DEFAULT 'off';
-- NULL = off. A conversation whose last message is older than this many
-- days gets auto-hidden from the chat list (same hidden_at mechanism as
-- manually deleting a chat) — swept client-side on chat-list load.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS auto_delete_chats_after_days INT;

-- ─── FOLLOWS ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS user_follows (
  follower_id   UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  following_id  UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (follower_id, following_id)
);

-- ─── POSTS ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS posts (
  id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id         UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender_username   TEXT,
  sender_name       TEXT,
  post_format       TEXT        NOT NULL,
  text_content      TEXT,
  background_color  TEXT,
  image_content     TEXT,
  audio_content     TEXT,
  video_content     TEXT,
  is_reply          BOOLEAN     NOT NULL DEFAULT FALSE,
  previous_post_id  UUID        REFERENCES posts(id) ON DELETE CASCADE,
  repost_of         UUID        REFERENCES posts(id) ON DELETE SET NULL,
  is_published      BOOLEAN     NOT NULL DEFAULT TRUE,
  scheduled_at      TIMESTAMPTZ,
  share_count       INT         NOT NULL DEFAULT 0,
  like_count        INT         NOT NULL DEFAULT 0,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE posts ADD COLUMN IF NOT EXISTS repost_of UUID REFERENCES posts(id) ON DELETE SET NULL;
-- A reply's previous_post_id always points at the ORIGINAL post (so a flat
-- "all comments on this post" query stays a single simple WHERE), but that
-- alone can't say which specific comment it's threaded under — every reply
-- rendered as its own flat top-level comment instead of nesting. NULL means
-- "a top-level comment on the post itself", same as before this column
-- existed.
ALTER TABLE posts ADD COLUMN IF NOT EXISTS parent_comment_id UUID REFERENCES posts(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_posts_parent_comment ON posts(parent_comment_id) WHERE parent_comment_id IS NOT NULL;
-- Trending admin controls — deliberately separate from like_count/share_count
-- (real engagement) so "Boost"/"Remove" never falsifies those numbers.
ALTER TABLE posts ADD COLUMN IF NOT EXISTS trending_boost    INT     NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS trending_excluded BOOLEAN NOT NULL DEFAULT FALSE;

-- ─── MEDIA FILES ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS media_files (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id     UUID        NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  media_type  TEXT        NOT NULL,
  image_file  TEXT,
  audio_file  TEXT,
  video_file  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── REACTIONS ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS post_reactions (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id     UUID        NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reaction    TEXT        NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (post_id, user_id)
);

-- ─── NOTIFICATIONS ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS notifications (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        TEXT,
  payload     JSONB       NOT NULL DEFAULT '{}',
  read_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ;

-- ─── CONVERSATIONS ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS conversations (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by  UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS conversation_participants (
  conversation_id  UUID        NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id          UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (conversation_id, user_id)
);

-- ─── MESSAGES ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS messages (
  id                        UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id           UUID        NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id                 UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_type              TEXT        NOT NULL DEFAULT 'text',
  text_content              TEXT,
  media_url                 TEXT,
  is_reply                  BOOLEAN     NOT NULL DEFAULT FALSE,
  previous_message_id       UUID        REFERENCES messages(id) ON DELETE SET NULL,
  previous_message_content  TEXT,
  previous_message_sender_id UUID       REFERENCES users(id) ON DELETE SET NULL,
  status                    TEXT        NOT NULL DEFAULT 'sent',
  edited_at                 TIMESTAMPTZ,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
-- Set on system-generated 'post_share' messages ("X uploaded a picture"),
-- pointing at the post to open when the user taps "View" in the chat.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS related_post_id UUID REFERENCES posts(id) ON DELETE SET NULL;
-- View-once media (WhatsApp-style): once the recipient opens it,
-- view_once_consumed_at is stamped and the media_url stops being served.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS view_once BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS view_once_consumed_at TIMESTAMPTZ;
-- Disappearing messages: set at send time from the sender's "Disappearing
-- Messages" chat setting; once past, GET /messages simply stops returning it.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS disappear_at TIMESTAMPTZ;
-- Multi-reply (WhatsApp-style "reply to up to 2 messages at once"): the
-- first quote still uses the original previous_message_* columns above,
-- this is only the optional second one.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS previous_message_id_2 UUID REFERENCES messages(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS previous_message_content_2 TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS previous_message_sender_id_2 UUID REFERENCES users(id) ON DELETE SET NULL;
-- Grouped multi-photo album (WhatsApp-style "send as one message, N
-- photos"): routes/conversations.js has inserted into this column since the
-- "Support grouped multi-photo chat messages" change, but it was never
-- actually added to this tracked schema — on any database that only ever
-- ran schema.sql (a fresh Neon project, a restore, a new environment), every
-- single message send would 500 with "column media_urls does not exist",
-- not just multi-photo ones, since it's in the INSERT's column list
-- unconditionally.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS media_urls TEXT[];

-- ─── MESSAGE READS (per-user) ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS message_reads (
  message_id  UUID        NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (message_id, user_id)
);

-- ─── CONVERSATION USER SETTINGS (pin/mute/mode/theme) ────────────────────────
CREATE TABLE IF NOT EXISTS conversation_user_settings (
  conversation_id     UUID        NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id             UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pinned              BOOLEAN     NOT NULL DEFAULT FALSE,
  muted               BOOLEAN     NOT NULL DEFAULT FALSE,
  chat_mode           TEXT        NOT NULL DEFAULT 'mixed',
  disappearing        TEXT        NOT NULL DEFAULT 'off',
  auto_clear_enabled  BOOLEAN     NOT NULL DEFAULT FALSE,
  auto_clear_start    TEXT,
  auto_clear_end      TEXT,
  -- Stamped when auto_clear_enabled flips to true, cleared when it flips
  -- back to false — the sweep only ever considers messages sent after this.
  auto_clear_enabled_at TIMESTAMPTZ,
  theme_index         INT         NOT NULL DEFAULT 0,
  notification_tone   TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (conversation_id, user_id)
);
ALTER TABLE conversation_user_settings ADD COLUMN IF NOT EXISTS auto_clear_enabled_at TIMESTAMPTZ;
-- "Delete chat" (per-user, like WhatsApp) — hides it from this user's list
-- until a newer message arrives; never touches the other participant's copy
-- or the messages themselves. See GET / and DELETE /:convId below.
ALTER TABLE conversation_user_settings ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ;

-- ─── HASHTAGS + MENTIONS ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS hashtags (
  tag         TEXT        PRIMARY KEY,
  usage_count INT         NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS post_hashtags (
  post_id  UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  tag      TEXT NOT NULL REFERENCES hashtags(tag) ON DELETE CASCADE,
  PRIMARY KEY (post_id, tag)
);

CREATE TABLE IF NOT EXISTS post_mentions (
  post_id            UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  mentioned_user_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mentioned_username TEXT,
  PRIMARY KEY (post_id, mentioned_user_id)
);

-- One row per (post, viewer) so re-viewing your own feed doesn't inflate the
-- count — view_count on posts is how many *distinct people* saw it.
CREATE TABLE IF NOT EXISTS post_views (
  post_id    UUID        NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, user_id)
);

ALTER TABLE posts ADD COLUMN IF NOT EXISTS view_count INT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS post_bookmarks (
  post_id    UUID        NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_bookmarks_user ON post_bookmarks(user_id, created_at DESC);

-- ─── STICKERS (chat) ──────────────────────────────────────────────────────────
-- User-created only for now (cropped from a photo, client-side, no server
-- processing) — no shared/default packs yet, just each user's own stickers,
-- persisted so they survive app reinstalls/new devices instead of living
-- only in local storage.
CREATE TABLE IF NOT EXISTS stickers (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  image_url   TEXT        NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_stickers_user ON stickers(user_id, created_at DESC);

-- Sharing a sticker submits it for admin approval (is_shared=TRUE,
-- approved=FALSE) before it appears in anyone else's public feed — the
-- safety stopgap for user-submitted public images until real content
-- scanning is wired up.
ALTER TABLE stickers ADD COLUMN IF NOT EXISTS is_shared  BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE stickers ADD COLUMN IF NOT EXISTS approved   BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE stickers ADD COLUMN IF NOT EXISTS is_blurred BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_stickers_shared ON stickers(is_shared, approved, created_at DESC);

-- Per-viewer hide for a shared sticker — like a muted word, this only
-- removes it from this one viewer's public feed, never deletes it or
-- affects anyone else, and never affects stickers already sent in chats.
CREATE TABLE IF NOT EXISTS sticker_hides (
  sticker_id UUID        NOT NULL REFERENCES stickers(id) ON DELETE CASCADE,
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (sticker_id, user_id)
);

-- "Delete" on a message you didn't send only removes it from your own
-- view ("delete for me") — the sender is the only one who can delete a
-- message for everyone (see DELETE /conversations/:id/messages/:id,
-- sender-only). Same per-viewer-hide pattern as sticker_hides.
CREATE TABLE IF NOT EXISTS message_hides (
  message_id UUID        NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (message_id, user_id)
);

-- ─── CUSTOM EMOJIS (chat) ─────────────────────────────────────────────────────
-- Admin-managed library replacing the old hardcoded bundled-asset list, so
-- new emojis can be added/renamed/blurred/removed without an app release.
CREATE TABLE IF NOT EXISTS emojis (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT        UNIQUE NOT NULL,
  image_url   TEXT        NOT NULL,
  is_blurred  BOOLEAN     NOT NULL DEFAULT FALSE,
  created_by  UUID        REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_emojis_name ON emojis(name);

-- 'chat' = general inline/composer emoji library (unlimited). 'reaction' =
-- the curated set shown in the comment/post reaction picker — capped at 6
-- (enforced in routes/admin.js, not here) so it stays a fixed, scannable
-- row like Facebook's reaction bar, admin-swappable instead of hardcoded.
ALTER TABLE emojis ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'chat';
CREATE INDEX IF NOT EXISTS idx_emojis_category ON emojis(category);

-- ─── EVENTS (Discover/Explore "Events" tab) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS events (
  id                    UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  host_id               UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title                 TEXT        NOT NULL,
  category              TEXT        NOT NULL DEFAULT 'Other',
  area_name             TEXT        NOT NULL,
  guests_limit          INT,
  is_guest_list_public  BOOLEAN     NOT NULL DEFAULT TRUE,
  closes_at             TIMESTAMPTZ,
  expires_at            TIMESTAMPTZ,
  cancelled_at          TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS event_attendees (
  event_id   UUID        NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (event_id, user_id)
);

CREATE TABLE IF NOT EXISTS event_ratings (
  event_id   UUID        NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating     INT         NOT NULL CHECK (rating BETWEEN 1 AND 5),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (event_id, user_id)
);

CREATE TABLE IF NOT EXISTS event_reports (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id   UUID        NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason     TEXT        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_events_created  ON events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_host     ON events(host_id);
CREATE INDEX IF NOT EXISTS idx_event_attendees_user ON event_attendees(user_id);

-- Post-event discussion thread — only opens once the event has actually
-- ended (expires_at passed, not cancelled) and closes again 3 days later;
-- enforced in routes/events.js, this table just stores whatever lands while
-- the window's open.
CREATE TABLE IF NOT EXISTS event_comments (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      UUID        NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id       UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text_content  TEXT,
  image_content TEXT,
  audio_content TEXT,
  video_content TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_event_comments_event ON event_comments(event_id, created_at ASC);

-- ─── ADMIN / MODERATION ─────────────────────────────────────────────────────
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin      BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_banned     BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_at     TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_reason TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ban_expires_at TIMESTAMPTZ; -- NULL = permanent (or not banned)
ALTER TABLE users ADD COLUMN IF NOT EXISTS warnings_count INT NOT NULL DEFAULT 0;
-- Additive RBAC — every existing is_admin=true account defaults to 'master'
-- with every permission on, so nothing that already works loses access.
ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_role TEXT; -- 'master' | 'staff' | 'auditor', NULL for non-admins
ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_permissions JSONB NOT NULL DEFAULT '{}'::jsonb;
UPDATE users SET admin_role = 'master' WHERE is_admin = TRUE AND admin_role IS NULL;
UPDATE users SET admin_permissions = '{
  "dashboardView": true,
  "reportsView": true, "reportsIgnore": true, "reportsWarn": true, "reportsDelete": true,
  "usersView": true, "usersWarn": true, "usersSuspend": true, "usersBan": true, "usersLiftBan": true,
  "contentView": true, "contentDelete": true,
  "trendingView": true, "trendingBoost": true, "trendingRemove": true,
  "callsView": true, "callsEnd": true, "callsRestrict": true,
  "settingsView": true, "settingsEdit": true,
  "appealsView": true, "appealsApprove": true, "appealsDeny": true,
  "staffManage": true
}'::jsonb WHERE is_admin = TRUE AND admin_permissions = '{}'::jsonb;

-- Random-call safety flags (Discover match queue enforces these live —
-- see realtime/presence.js discover_join)
ALTER TABLE users ADD COLUMN IF NOT EXISTS calls_restricted BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS calls_watched    BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS appeals (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  violation_type   TEXT,
  original_action  TEXT,
  message          TEXT        NOT NULL,
  status           TEXT        NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'denied'
  reviewed_by      UUID        REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at      TIMESTAMPTZ,
  review_notes     TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS banned_words (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  word        TEXT        UNIQUE NOT NULL,
  created_by  UUID        REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS violation_rules (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT        NOT NULL,
  pattern     TEXT        NOT NULL, -- regex, matched against post text_content
  action      TEXT        NOT NULL DEFAULT 'Auto-flag', -- 'Auto-flag' | 'Auto-delete' | 'Review Required'
  strikes     INT         NOT NULL DEFAULT 1,
  enabled     BOOLEAN     NOT NULL DEFAULT TRUE,
  created_by  UUID        REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS app_settings (
  key         TEXT        PRIMARY KEY,
  value       JSONB       NOT NULL,
  updated_by  UUID        REFERENCES users(id) ON DELETE SET NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id           BIGSERIAL   PRIMARY KEY,
  actor_id     UUID        REFERENCES users(id) ON DELETE SET NULL,
  actor_name   TEXT,
  action       TEXT        NOT NULL,
  target_type  TEXT,
  target_id    TEXT,
  meta         JSONB,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Generic report against a post, user, or message — target_id is
-- intentionally not a foreign key since it points at whichever table
-- target_type names (a post being reported doesn't reference the same
-- table a reported user would).
CREATE TABLE IF NOT EXISTS content_reports (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id   UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type   TEXT        NOT NULL, -- 'post' | 'user' | 'message'
  target_id     UUID        NOT NULL,
  content_type  TEXT,                 -- 'image' | 'video' | 'text' | 'audio' | 'other' — snapshotted at report time for the Reports-by-type breakdown
  reason        TEXT        NOT NULL, -- 'spam' | 'harassment' | 'nudity' | 'hate_speech' | 'violence' | 'other'
  details       TEXT,
  status        TEXT        NOT NULL DEFAULT 'pending', -- 'pending' | 'under_review' | 'resolved' | 'dismissed'
  resolved_by   UUID        REFERENCES users(id) ON DELETE SET NULL,
  resolved_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Call history — the WebRTC signaling in realtime/presence.js was previously
-- 100% ephemeral (nothing persisted), so an admin dashboard had no real data
-- to show for calls at all. Logged from that same relay on offer/answer/end.
CREATE TABLE IF NOT EXISTS calls (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  caller_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  callee_id    UUID        REFERENCES users(id) ON DELETE SET NULL,
  call_type    TEXT        NOT NULL DEFAULT 'voice', -- 'voice' | 'video'
  is_discover  BOOLEAN     NOT NULL DEFAULT FALSE,
  status       TEXT        NOT NULL DEFAULT 'ringing', -- 'ringing' | 'active' | 'ended' | 'rejected' | 'unavailable'
  started_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  connected_at TIMESTAMPTZ,
  ended_at     TIMESTAMPTZ
);

-- Added after `calls` already existed in production — CREATE TABLE IF NOT
-- EXISTS silently no-ops on an existing table, so these must be explicit
-- ALTERs (a prior version baked them into the CREATE TABLE above and it
-- quietly never applied on live data, then broke the index below and rolled
-- back the whole schema.sql transaction on every boot).
ALTER TABLE calls ADD COLUMN IF NOT EXISTS end_reason        TEXT;       -- 'user_hangup' | 'admin_action' | 'age_protection'
ALTER TABLE calls ADD COLUMN IF NOT EXISTS ended_by          UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS reports_count     INT NOT NULL DEFAULT 0;
-- Real ages computed from profiles.birth_date at call time — this is what
-- actually powers the age-safety alert, not a placeholder.
ALTER TABLE calls ADD COLUMN IF NOT EXISTS caller_age        INT;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS callee_age        INT;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS age_alert         BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE calls ADD COLUMN IF NOT EXISTS age_alert_reason  TEXT;

CREATE INDEX IF NOT EXISTS idx_reports_status  ON content_reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_target  ON content_reports(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_calls_started   ON calls(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_calls_status    ON calls(status);
CREATE INDEX IF NOT EXISTS idx_calls_age_alert ON calls(age_alert) WHERE age_alert = TRUE;
CREATE INDEX IF NOT EXISTS idx_appeals_status  ON appeals(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_created   ON admin_audit_logs(created_at DESC);

-- ─── INDEXES ──────────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_posts_sender     ON posts(sender_id);
CREATE INDEX IF NOT EXISTS idx_posts_created    ON posts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_scheduled  ON posts(is_published, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_posts_repost_of  ON posts(repost_of);
CREATE INDEX IF NOT EXISTS idx_media_post       ON media_files(post_id);
CREATE INDEX IF NOT EXISTS idx_reactions_post   ON post_reactions(post_id);
CREATE INDEX IF NOT EXISTS idx_follows_follower ON user_follows(follower_id);
CREATE INDEX IF NOT EXISTS idx_follows_following ON user_follows(following_id);
CREATE INDEX IF NOT EXISTS idx_cp_user          ON conversation_participants(user_id);
CREATE INDEX IF NOT EXISTS idx_messages_conv    ON messages(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_message_reads_user ON message_reads(user_id, read_at DESC);
CREATE INDEX IF NOT EXISTS idx_hashtags_usage   ON hashtags(usage_count DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_post_hashtags_tag ON post_hashtags(tag);
CREATE INDEX IF NOT EXISTS idx_notif_user       ON notifications(user_id, created_at DESC);

-- ─── UPDATED_AT TRIGGER ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS users_upd    ON users;
CREATE TRIGGER users_upd    BEFORE UPDATE ON users    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS profiles_upd ON profiles;
CREATE TRIGGER profiles_upd BEFORE UPDATE ON profiles FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS posts_upd    ON posts;
CREATE TRIGGER posts_upd    BEFORE UPDATE ON posts    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS media_upd    ON media_files;
CREATE TRIGGER media_upd    BEFORE UPDATE ON media_files FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS messages_upd ON messages;
CREATE TRIGGER messages_upd BEFORE UPDATE ON messages FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS hashtags_upd ON hashtags;
CREATE TRIGGER hashtags_upd BEFORE UPDATE ON hashtags FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ─── MEDIA BLOBS ──────────────────────────────────────────────────────────────
-- Stopgap direct-to-Postgres file storage (images/video/audio/documents),
-- replacing Cloudinary for now since no account for that was available.
-- Every byte uploaded lives in this table from here on — fine for getting
-- unblocked today, but migrate to real object storage (Cloudinary/S3/R2)
-- before this is carrying real user-scale traffic; Postgres isn't built to
-- hold growing binary media long-term.
CREATE TABLE IF NOT EXISTS media_blobs (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  mime_type   TEXT        NOT NULL DEFAULT 'application/octet-stream',
  data        BYTEA       NOT NULL,
  size_bytes  INT         NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
