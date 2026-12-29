 const router = require('express').Router();
const pool = require('../db');
const authMw = require('../middleware/auth');
const { v4: uuidv4 } = require('uuid');

const defaultSettings = {
  pinned: false,
  muted: false,
  chat_mode: 'mixed',
  disappearing: 'off',
  auto_clear_enabled: false,
  auto_clear_start: null,
  auto_clear_end: null,
  theme_index: 0,
  notification_tone: null,
};

const normalizeChatMode = (v) => {
  const s = (v || '').toString().toLowerCase();
  if (s.includes('text')) return 'textOnly';
  if (s.includes('voice')) return 'voiceOnly';
  if (s.includes('call')) return 'callsOnly';
  return 'mixed';
};

const normalizeDisappearing = (v) => {
  const s = (v || '').toString().toLowerCase();
  if (s.includes('five')) return 'fiveSeconds';
  if (s.includes('hour')) return 'oneHour';
  if (s.includes('day')) return 'oneDay';
  return 'off';
};

// GET /conversations
router.get('/', authMw, async (req, res) => {
  try {
    // Ordered by most recent activity (newest message first, falling back to
    // the conversation's own created_at for one with no messages yet) — a
    // plain unordered SELECT meant a chat with a brand-new message just sat
    // wherever it happened to be instead of floating to the top like every
    // other chat app.
    //
    // A conversation this user deleted (conversation_user_settings.hidden_at
    // set, see DELETE /:convId below) is excluded *unless* a message has
    // arrived since — deleting a chat only clears it from your own list, it
    // doesn't stop the other participant from messaging you again, and WhatsApp
    // -style, that brings it back instead of silently eating their message.
    const cpR = await pool.query(
      `SELECT cp.conversation_id
       FROM conversation_participants cp
       LEFT JOIN LATERAL (
         SELECT created_at FROM messages
         WHERE conversation_id = cp.conversation_id
         ORDER BY created_at DESC LIMIT 1
       ) AS lm ON TRUE
       LEFT JOIN conversations c ON c.id = cp.conversation_id
       LEFT JOIN conversation_user_settings cus
         ON cus.conversation_id = cp.conversation_id AND cus.user_id = cp.user_id
       WHERE cp.user_id = $1
         AND (cus.hidden_at IS NULL OR lm.created_at > cus.hidden_at)
       ORDER BY COALESCE(lm.created_at, c.created_at) DESC`,
      [req.user.id]
    );
    const convIds = cpR.rows.map((r) => r.conversation_id);
    if (!convIds.length) return res.json({ data: { result: [] } });

    // A conversation with no conversation_user_settings row yet (never
    // opened its settings, never changed anything) used to fall back to a
    // hardcoded green/mixed/off default — ignoring the account-level
    // defaults the user actually set in Chat Settings. New chats now start
    // from those instead, same as a brand-new per-chat override would.
    const profileDefaultsR = await pool.query(
      'SELECT default_chat_theme_index, default_disappearing FROM profiles WHERE user_id = $1',
      [req.user.id]
    );
    const accountDefaults = {
      ...defaultSettings,
      theme_index: profileDefaultsR.rows[0]?.default_chat_theme_index ?? defaultSettings.theme_index,
      disappearing: profileDefaultsR.rows[0]?.default_disappearing || defaultSettings.disappearing,
    };

    const result = await Promise.all(
      convIds.map(async (convId) => {
        const [partR, msgR, settingsR, otherSettingsR, unreadR] = await Promise.all([
          pool.query(
            `SELECT p.user_id AS id, p.username, p.profile_picture
             FROM conversation_participants cp
             JOIN profiles p ON p.user_id = cp.user_id
             WHERE cp.conversation_id = $1`,
            [convId]
          ),
          pool.query(
            'SELECT * FROM messages WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT 1',
            [convId]
          ),
          pool.query(
            `SELECT pinned, muted, chat_mode, disappearing, auto_clear_enabled,
                    auto_clear_start, auto_clear_end, auto_clear_enabled_at, theme_index, notification_tone
             FROM conversation_user_settings
             WHERE conversation_id = $1 AND user_id = $2`,
            [convId, req.user.id]
          ),
          // Other participant's chat_mode — only meaningful for 1-on-1 chats.
          // This is what tells *this* user how the other person wants to be
          // contacted (their declared restriction), not the other way round.
          pool.query(
            `SELECT cus.chat_mode
             FROM conversation_participants cp
             LEFT JOIN conversation_user_settings cus
               ON cus.conversation_id = cp.conversation_id AND cus.user_id = cp.user_id
             WHERE cp.conversation_id = $1 AND cp.user_id <> $2`,
            [convId, req.user.id]
          ),
          pool.query(
            `SELECT COUNT(*) AS cnt
             FROM messages m
             WHERE m.conversation_id = $1
               AND m.sender_id <> $2
               AND NOT EXISTS (
                 SELECT 1 FROM message_reads mr
                 WHERE mr.message_id = m.id AND mr.user_id = $2
               )`,
            [convId, req.user.id]
          ),
        ]);
        const settings = settingsR.rows[0] || accountDefaults;
        const otherChatMode = otherSettingsR.rows.length === 1
          ? (otherSettingsR.rows[0].chat_mode || defaultSettings.chat_mode)
          : null;
        return {
          id: convId,
          participants: partR.rows,
          last_message: msgR.rows[0] || null,
          settings,
          other_chat_mode: otherChatMode,
          unread: unreadR.rows[0]?.cnt || 0,
        };
      })
    );

    return res.json({ data: { result } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// DELETE /conversations/:convId — "delete chat" for this user only. Hides it
// from GET / (see the hidden_at filter there) without touching the other
// participant's copy or any messages — a new message arriving un-hides it.
router.delete('/:convId', authMw, async (req, res) => {
  try {
    const check = await pool.query(
      'SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2',
      [req.params.convId, req.user.id]
    );
    if (!check.rows.length)
      return res.status(403).json({ errors: { detail: 'Not a participant' } });

    await pool.query(
      `INSERT INTO conversation_user_settings (conversation_id, user_id, hidden_at)
       VALUES ($1,$2,NOW())
       ON DUPLICATE KEY UPDATE hidden_at = NOW(), updated_at = NOW()`,
      [req.params.convId, req.user.id]
    );
    return res.json({ success: true });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// GET /conversations/:convId/settings
router.get('/:convId/settings', authMw, async (req, res) => {
  try {
    const check = await pool.query(
      'SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2',
      [req.params.convId, req.user.id]
    );
    if (!check.rows.length)
      return res.status(403).json({ errors: { detail: 'Not a participant' } });

    const r = await pool.query(
      `SELECT pinned, muted, chat_mode, disappearing, auto_clear_enabled,
              auto_clear_start, auto_clear_end, auto_clear_enabled_at, theme_index, notification_tone
       FROM conversation_user_settings
       WHERE conversation_id = $1 AND user_id = $2`,
      [req.params.convId, req.user.id]
    );
    if (r.rows.length) return res.json({ data: r.rows[0] });

    // No per-conversation override yet — fall back to the account-level
    // defaults from Chat Settings instead of the hardcoded green/mixed/off
    // default, same as the conversation list does.
    const profileDefaultsR = await pool.query(
      'SELECT default_chat_theme_index, default_disappearing FROM profiles WHERE user_id = $1',
      [req.user.id]
    );
    return res.json({
      data: {
        ...defaultSettings,
        theme_index: profileDefaultsR.rows[0]?.default_chat_theme_index ?? defaultSettings.theme_index,
        disappearing: profileDefaultsR.rows[0]?.default_disappearing || defaultSettings.disappearing,
      },
    });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// PUT /conversations/:convId/settings
router.put('/:convId/settings', authMw, async (req, res) => {
  const {
    pinned,
    muted,
    chatMode,
    disappearing,
    autoClearEnabled,
    autoClearStart,
    autoClearEnd,
    autoClearEnabledAt,
    clearAutoClearEnabledAt,
    themeIndex,
    notificationTone,
  } = req.body || {};
  try {
    const check = await pool.query(
      'SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2',
      [req.params.convId, req.user.id]
    );
    if (!check.rows.length)
      return res.status(403).json({ errors: { detail: 'Not a participant' } });

    // A partial body (e.g. { chatMode: 'mixed' } from the quick-change menu)
    // must only touch the fields it actually sent — the previous version
    // unconditionally overwrote every column with a hardcoded default for
    // anything omitted, so changing just the chat mode silently reset the
    // theme/disappearing/auto-clear settings back to defaults every time.
    // COALESCE against the existing row (falling back to hardcoded defaults
    // only for a brand-new row) fixes that. The existing row's own columns
    // are referenced unqualified (bare `pinned`, not `table.pinned`) since
    // that's how MySQL's ON DUPLICATE KEY UPDATE exposes the pre-update row.
    await pool.query(
      `INSERT INTO conversation_user_settings
        (conversation_id, user_id, pinned, muted, chat_mode, disappearing, auto_clear_enabled,
         auto_clear_start, auto_clear_end, auto_clear_enabled_at, theme_index, notification_tone)
       VALUES
        ($1,$2,
         COALESCE($3, $14), COALESCE($4, $15),
         COALESCE($5, $16), COALESCE($6, $17),
         COALESCE($7, $18), $8, $9, $12,
         COALESCE($10, $19), $11)
       ON DUPLICATE KEY UPDATE
        pinned = COALESCE($3, pinned),
        muted = COALESCE($4, muted),
        chat_mode = COALESCE($5, chat_mode),
        disappearing = COALESCE($6, disappearing),
        auto_clear_enabled = COALESCE($7, auto_clear_enabled),
        auto_clear_start = COALESCE($8, auto_clear_start),
        auto_clear_end = COALESCE($9, auto_clear_end),
        auto_clear_enabled_at = CASE
          WHEN $13 = TRUE THEN NULL
          ELSE COALESCE($12, auto_clear_enabled_at)
        END,
        theme_index = COALESCE($10, theme_index),
        notification_tone = COALESCE($11, notification_tone),
        updated_at = NOW()`,
      [
        req.params.convId,
        req.user.id,
        pinned ?? null,
        muted ?? null,
        chatMode ? normalizeChatMode(chatMode) : null,
        disappearing ? normalizeDisappearing(disappearing) : null,
        autoClearEnabled ?? null,
        autoClearStart ?? null,
        autoClearEnd ?? null,
        themeIndex ?? null,
        notificationTone ?? null,
        autoClearEnabledAt ?? null,
        clearAutoClearEnabledAt === true,
        defaultSettings.pinned,
        defaultSettings.muted,
        defaultSettings.chat_mode,
        defaultSettings.disappearing,
        defaultSettings.auto_clear_enabled,
        defaultSettings.theme_index,
      ]
    );
    const saved = await pool.query(
      `SELECT pinned, muted, chat_mode, disappearing, auto_clear_enabled,
              auto_clear_start, auto_clear_end, auto_clear_enabled_at, theme_index, notification_tone
       FROM conversation_user_settings WHERE conversation_id = $1 AND user_id = $2`,
      [req.params.convId, req.user.id]
    );
    return res.json({ success: true, data: saved.rows[0] });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// POST /conversations  (find-or-create for 1-on-1; always create for group)
router.post('/', authMw, async (req, res) => {
  const { participantIds, phoneNumber } = req.body;
  try {
    let ids = [...new Set([...(participantIds || []), req.user.id])];
    if (phoneNumber && (!participantIds || !participantIds.length)) {
      const pr = await pool.query('SELECT user_id FROM profiles WHERE phone_number = $1 LIMIT 1', [
        phoneNumber,
      ]);
      const otherId = pr.rows[0]?.user_id;
      if (!otherId) return res.status(404).json({ errors: { detail: 'User not found' } });
      ids = [...new Set([req.user.id, otherId])];
    }

    // For 1-on-1 chats, find an existing conversation with exactly these two users
    if (ids.length === 2) {
      const existing = await pool.query(
        `SELECT cp1.conversation_id AS id
         FROM conversation_participants cp1
         JOIN conversation_participants cp2
           ON cp1.conversation_id = cp2.conversation_id AND cp2.user_id = $2
         WHERE cp1.user_id = $1
           AND (SELECT COUNT(*) FROM conversation_participants
                WHERE conversation_id = cp1.conversation_id) = 2
         LIMIT 1`,
        [ids[0], ids[1]]
      );
      if (existing.rows.length) {
        return res.json({ success: true, data: { id: existing.rows[0].id }, existing: true });
      }
    }

    const convId = uuidv4();
    await pool.query(
      'INSERT INTO conversations (id, created_by) VALUES ($1,$2)',
      [convId, req.user.id]
    );
    for (const id of ids) {
      await pool.query(
        'INSERT IGNORE INTO conversation_participants (conversation_id, user_id) VALUES ($1,$2)',
        [convId, id]
      );
    }
    return res.json({ success: true, data: { id: convId } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// GET /conversations/:convId/messages
router.get('/:convId/messages', authMw, async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const size = parseInt(req.query.page_size) || 50;
  const offset = (page - 1) * size;
  try {
    const check = await pool.query(
      'SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2',
      [req.params.convId, req.user.id]
    );
    if (!check.rows.length)
      return res.status(403).json({ errors: { detail: 'Not a participant' } });

    // Opportunistic cleanup — no cron needed, expired rows just get swept the
    // next time anyone opens this conversation.
    await pool.query(
      'DELETE FROM messages WHERE conversation_id = $1 AND disappear_at IS NOT NULL AND disappear_at <= NOW()',
      [req.params.convId]
    );

    // Best-effort "delivered" tick: the recipient's client loading this
    // conversation's messages is the closest signal we have to "it reached
    // their device" without separate push infrastructure. Only ever moves
    // sent -> delivered, never touches an already-'read' row.
    await pool.query(
      `UPDATE messages SET status = 'delivered'
       WHERE conversation_id = $1 AND sender_id <> $2 AND status = 'sent'`,
      [req.params.convId, req.user.id]
    );

    const r = await pool.query(
      `SELECT m.*, p.username AS previous_message_sender_username,
              p2.username AS previous_message_sender_username_2
       FROM messages m
       LEFT JOIN profiles p ON p.user_id = m.previous_message_sender_id
       LEFT JOIN profiles p2 ON p2.user_id = m.previous_message_sender_id_2
       LEFT JOIN message_hides mh ON mh.message_id = m.id AND mh.user_id = $4
       WHERE m.conversation_id = $1 AND mh.message_id IS NULL
       ORDER BY m.created_at DESC LIMIT $2 OFFSET $3`,
      [req.params.convId, size, offset, req.user.id]
    );
    // A view-once media message stops being servable to anyone but its
    // sender the instant it's been consumed — the row stays for history,
    // just with media_url nulled out for the recipient.
    const rows = r.rows.map((row) => {
      if (row.view_once && row.view_once_consumed_at && row.sender_id !== req.user.id) {
        return { ...row, media_url: null };
      }
      return row;
    });
    return res.json({ data: { result: rows } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// POST /conversations/:convId/messages
const disappearingDurationMs = {
  fiveSeconds: 5 * 1000,
  oneHour: 60 * 60 * 1000,
  oneDay: 24 * 60 * 60 * 1000,
};

router.post('/:convId/messages', authMw, async (req, res) => {
  const { text, type, mediaUrl, mediaUrls, isReply, previousMessageId, previousMessageId2, viewOnce, disappearing } = req.body;
  try {
    const partR = await pool.query(
      'SELECT user_id FROM conversation_participants WHERE conversation_id = $1',
      [req.params.convId]
    );
    if (!partR.rows.some((row) => row.user_id === req.user.id))
      return res.status(403).json({ errors: { detail: 'Not a participant' } });

    // Enforce the recipient's declared chat_mode for 1-on-1 conversations
    // (skip for group chats — no single "the recipient" to check against).
    const others = partR.rows.map((row) => row.user_id).filter((id) => id !== req.user.id);
    if (others.length === 1) {
      const modeR = await pool.query(
        'SELECT chat_mode FROM conversation_user_settings WHERE conversation_id = $1 AND user_id = $2',
        [req.params.convId, others[0]]
      );
      const recipientMode = modeR.rows[0]?.chat_mode || 'mixed';
      const msgType = (type || 'text').toLowerCase();
      const blocked =
        recipientMode === 'callsOnly' ||
        (recipientMode === 'textOnly' && msgType !== 'text') ||
        (recipientMode === 'voiceOnly' && msgType !== 'audio');
      if (blocked) {
        const recipientP = await pool.query('SELECT username FROM profiles WHERE user_id = $1', [others[0]]);
        const recipientName = recipientP.rows[0]?.username || 'This user';
        const modeLabel =
          { textOnly: 'text messages', voiceOnly: 'voice notes', callsOnly: 'calls' }[recipientMode] ||
          recipientMode;
        return res.status(422).json({
          errors: { detail: `This won't be delivered — ${recipientName} only accepts ${modeLabel}.` },
        });
      }
    }

    // Snapshot the quoted message(s) server-side (not trusting whatever the
    // client claims it said) so the reply preview survives edits/deletes and
    // reloads on any device. Up to 2 quotes (multi-reply).
    async function snapshotQuote(id) {
      if (!id) return { content: null, senderId: null };
      const prevR = await pool.query(
        'SELECT sender_id, message_type, text_content FROM messages WHERE id = $1 AND conversation_id = $2',
        [id, req.params.convId]
      );
      const prev = prevR.rows[0];
      if (!prev) return { content: null, senderId: null };
      const typeLabel = { image: 'Photo', video: 'Video', audio: 'Voice Note' }[prev.message_type];
      return { content: typeLabel || prev.text_content || '', senderId: prev.sender_id };
    }
    const quote1 = isReply ? await snapshotQuote(previousMessageId) : { content: null, senderId: null };
    const quote2 = isReply ? await snapshotQuote(previousMessageId2) : { content: null, senderId: null };

    const disappearMs = disappearingDurationMs[disappearing];
    const disappearAt = disappearMs ? new Date(Date.now() + disappearMs) : null;

    // Multiple photos picked together used to go out as one separate
    // message per photo — N stacked full-size bubbles instead of one
    // grouped album, which is what actually looked broken. mediaUrls
    // (plural) carries the whole batch as one message; media_url keeps the
    // first one for any older client/query that only ever reads the
    // singular column.
    const urlList = Array.isArray(mediaUrls) && mediaUrls.length ? mediaUrls : null;
    const messageId = uuidv4();
    await pool.query(
      `INSERT INTO messages
         (id, conversation_id, sender_id, message_type, text_content, media_url, media_urls, is_reply,
          previous_message_id, previous_message_content, previous_message_sender_id,
          previous_message_id_2, previous_message_content_2, previous_message_sender_id_2,
          view_once, disappear_at, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'sent')`,
      [messageId, req.params.convId, req.user.id,
       type || 'text', text || '',
       urlList ? urlList[0] : (mediaUrl || null),
       urlList ? JSON.stringify(urlList) : null,
       isReply || false,
       previousMessageId || null,
       quote1.content,
       quote1.senderId,
       previousMessageId2 || null,
       quote2.content,
       quote2.senderId,
       viewOnce === true,
       disappearAt]
    );
    const saved = (await pool.query('SELECT * FROM messages WHERE id = $1', [messageId])).rows[0];

    const actorR = await pool.query('SELECT username FROM profiles WHERE user_id = $1', [req.user.id]);
    const actorUsername = actorR.rows[0]?.username || 'Someone';
    for (const userId of others) {
      await pool.query(`INSERT INTO notifications (id, user_id, type, payload) VALUES ($1,$2,'chat_message',$3)`, [
        uuidv4(),
        userId,
        JSON.stringify({
          actor_id: req.user.id,
          actor_username: actorUsername,
          conversation_id: req.params.convId,
          message_id: saved.id,
          message: `${actorUsername} sent you a message`,
        }),
      ]);
    }
    return res.json({ success: true, data: saved });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// PUT /conversations/:convId/messages/:messageId  (edit)
router.put('/:convId/messages/:messageId', authMw, async (req, res) => {
  const { text } = req.body || {};
  try {
    const check = await pool.query(
      'SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2',
      [req.params.convId, req.user.id]
    );
    if (!check.rows.length)
      return res.status(403).json({ errors: { detail: 'Not a participant' } });

    // Client already hides "Edit" past 10 minutes, but that's trivially
    // bypassable (stale UI, direct API call) — enforce the real deadline here.
    const r = await pool.query(
      `UPDATE messages
       SET text_content = $1, edited_at = NOW(), updated_at = NOW()
       WHERE id = $2 AND conversation_id = $3 AND sender_id = $4
         AND created_at > NOW() - INTERVAL 10 MINUTE`,
      [text || '', req.params.messageId, req.params.convId, req.user.id]
    );
    if (!r.rowCount) {
      const existsR = await pool.query(
        'SELECT 1 FROM messages WHERE id = $1 AND conversation_id = $2 AND sender_id = $3',
        [req.params.messageId, req.params.convId, req.user.id]
      );
      if (existsR.rows.length) {
        return res.status(422).json({ errors: { detail: 'The 10-minute edit window for this message has passed' } });
      }
      return res.status(404).json({ errors: { detail: 'Message not found' } });
    }
    const updated = (await pool.query('SELECT * FROM messages WHERE id = $1', [req.params.messageId])).rows[0];
    return res.json({ success: true, data: updated });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// DELETE /conversations/:convId/messages/:messageId — "delete for everyone",
// sender only, and only within 20 minutes of sending (matches the "Delete
// for everyone" option in the long-press menu; past that window only
// "delete for me" — POST .../hide below — is offered). Client already
// hides the option past 20 minutes, but that's trivially bypassable, so the
// real deadline is enforced here same as the 10-minute edit window above.
router.delete('/:convId/messages/:messageId', authMw, async (req, res) => {
  try {
    const r = await pool.query(
      `DELETE FROM messages
       WHERE id = $1 AND conversation_id = $2 AND sender_id = $3
         AND created_at > NOW() - INTERVAL 20 MINUTE`,
      [req.params.messageId, req.params.convId, req.user.id]
    );
    if (!r.rowCount) {
      const existsR = await pool.query(
        'SELECT 1 FROM messages WHERE id = $1 AND conversation_id = $2 AND sender_id = $3',
        [req.params.messageId, req.params.convId, req.user.id]
      );
      if (existsR.rows.length) {
        return res.status(422).json({
          errors: { detail: 'The 20-minute "delete for everyone" window for this message has passed' },
        });
      }
      return res.status(404).json({ errors: { detail: 'Message not found' } });
    }
    return res.json({ success: true });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// POST /conversations/:convId/messages/:messageId/hide — "delete for me" on
// someone else's message: any participant can do this (unlike the
// sender-only hard DELETE above), and it only ever removes it from this
// one viewer's own message list.
router.post('/:convId/messages/:messageId/hide', authMw, async (req, res) => {
  try {
    const check = await pool.query(
      'SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2',
      [req.params.convId, req.user.id]
    );
    if (!check.rows.length)
      return res.status(403).json({ errors: { detail: 'Not a participant' } });

    await pool.query(
      'INSERT IGNORE INTO message_hides (message_id, user_id) VALUES ($1,$2)',
      [req.params.messageId, req.user.id]
    );
    return res.json({ success: true });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// POST /conversations/:convId/messages/:messageId/view-once
// Called the instant the recipient actually opens a view-once photo/video.
// Stamps it consumed so GET /messages stops returning the media_url to
// anyone but the sender from that point on — real one-time viewing, not
// just a local "already tapped" flag that resets on reload.
router.post('/:convId/messages/:messageId/view-once', authMw, async (req, res) => {
  try {
    const check = await pool.query(
      'SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2',
      [req.params.convId, req.user.id]
    );
    if (!check.rows.length)
      return res.status(403).json({ errors: { detail: 'Not a participant' } });

    const r = await pool.query(
      `UPDATE messages
       SET view_once_consumed_at = NOW()
       WHERE id = $1 AND conversation_id = $2 AND view_once = TRUE
         AND sender_id != $3 AND view_once_consumed_at IS NULL`,
      [req.params.messageId, req.params.convId, req.user.id]
    );
    if (!r.rowCount) {
      // Either not a view-once message, already consumed, or the sender
      // trying to "view" their own send — nothing to reveal in any case.
      return res.status(410).json({ errors: { detail: 'No longer available' } });
    }
    const mediaR = await pool.query('SELECT media_url FROM messages WHERE id = $1', [req.params.messageId]);
    return res.json({ success: true, data: { mediaUrl: mediaR.rows[0].media_url } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// PUT /conversations/:convId/read-all — marks every currently-unread message
// in this conversation as read, not just whatever page the client happened
// to have fetched. The client only ever loads the most recent 50 messages,
// so a conversation with a bigger backlog than that could never fully clear
// via the per-message route below — the unread badge would get stuck at
// "however many messages are older than the last 50", forever.
router.put('/:convId/read-all', authMw, async (req, res) => {
  try {
    const check = await pool.query(
      'SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2',
      [req.params.convId, req.user.id]
    );
    if (!check.rows.length)
      return res.status(403).json({ errors: { detail: 'Not a participant' } });

    const unreadR = await pool.query(
      `SELECT m.id FROM messages m
       WHERE m.conversation_id = $1 AND m.sender_id <> $2
         AND NOT EXISTS (SELECT 1 FROM message_reads mr WHERE mr.message_id = m.id AND mr.user_id = $2)`,
      [req.params.convId, req.user.id]
    );
    const ids = unreadR.rows.map((r) => r.id);
    if (ids.length) {
      const placeholders = ids.map((_, i) => `($${i * 2 + 1},$${i * 2 + 2})`).join(',');
      const params = ids.flatMap((id) => [id, req.user.id]);
      await pool.query(
        `INSERT IGNORE INTO message_reads (message_id, user_id) VALUES ${placeholders}`,
        params
      );
      await pool.query('UPDATE messages SET status = $1 WHERE id IN ($2)', ['read', ids]);
    }
    return res.json({ success: true, data: { markedCount: ids.length } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// PUT /conversations/:convId/messages/read
router.put('/:convId/messages/read', authMw, async (req, res) => {
  const { messageIds } = req.body;
  try {
    if (messageIds?.length) {
      const placeholders = messageIds.map((_, i) => `($${i * 2 + 1},$${i * 2 + 2})`).join(',');
      const params = messageIds.flatMap((id) => [id, req.user.id]);
      await pool.query(
        `INSERT IGNORE INTO message_reads (message_id, user_id) VALUES ${placeholders}`,
        params
      );
      await pool.query(
        'UPDATE messages SET status = $1 WHERE id IN ($2) AND conversation_id = $3',
        ['read', messageIds, req.params.convId]
      );
    }
    return res.json({ success: true });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

module.exports = router;
