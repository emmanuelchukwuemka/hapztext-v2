const router = require('express').Router();
const pool = require('../db');
const authMw = require('../middleware/auth');
const { v4: uuidv4 } = require('uuid');

const normalizeTag = (t) => (t || '').toLowerCase().replace(/^#+/, '').trim();
const normalizeMention = (m) => (m || '').toLowerCase().replace(/^@+/, '').trim();

const extractHashtags = (text) => {
  const s = (text || '').toString();
  const set = new Set();
  const re = /#([a-zA-Z0-9_]+)/g;
  let m;
  while ((m = re.exec(s)) !== null) set.add(normalizeTag(m[1]));
  return Array.from(set).filter(Boolean);
};

// Captures up to 4 space-separated words after '@' as one candidate phrase
// (e.g. "@green ranger" -> "green ranger"), since a real username like
// "green_ranger" is often typed with spaces instead of the actual
// underscore. Which word-count is the "real" mention gets resolved against
// actual usernames in syncMentionsAndNotify, since a plain regex can't know
// where a name ends in free text.
const extractMentionCandidates = (text) => {
  const s = (text || '').toString();
  const set = new Set();
  const re = /@([a-zA-Z0-9_]+(?:[ ][a-zA-Z0-9_]+){0,3})/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const phrase = m[1].trim();
    if (phrase) set.add(phrase);
  }
  return Array.from(set);
};

async function syncHashtags(postId, tags) {
  const oldR = await pool.query('SELECT tag FROM post_hashtags WHERE post_id = $1', [postId]);
  const oldTags = oldR.rows.map((r) => r.tag);
  const newTags = Array.from(new Set((tags || []).map(normalizeTag).filter(Boolean)));

  await pool.query('DELETE FROM post_hashtags WHERE post_id = $1', [postId]);

  for (const tag of newTags) {
    await pool.query('INSERT IGNORE INTO hashtags (tag) VALUES ($1)', [tag]);
    await pool.query('INSERT IGNORE INTO post_hashtags (post_id, tag) VALUES ($1,$2)', [
      postId,
      tag,
    ]);
  }

  const affected = Array.from(new Set([...oldTags, ...newTags]));
  for (const tag of affected) {
    await pool.query(
      `UPDATE hashtags SET usage_count = (SELECT COUNT(*) FROM post_hashtags WHERE tag = $1), updated_at = NOW()
       WHERE tag = $1`,
      [tag]
    );
  }
}

// Resolves free-text candidate phrases (e.g. "green ranger", already space-
// trimmed) against real usernames. Tries the phrase's full word count first,
// then progressively drops trailing words, converting spaces to underscores
// each time, and keeps the longest prefix that actually matches a username —
// so "@green ranger just landed" resolves to "green_ranger" without also
// swallowing "just"/"landed" into the match.
async function resolveMentionUsernames(candidates) {
  const tried = new Set();
  const toLookUp = new Set();
  for (const phrase of candidates || []) {
    const words = phrase.toLowerCase().split(/\s+/).filter(Boolean);
    for (let n = words.length; n >= 1; n--) {
      const slice = words.slice(0, n);
      // Usernames in this app aren't forced into underscore-only handles —
      // registration allows spaces (e.g. "Green Ranger") — so a mention
      // typed with spaces could be either the literal username or someone
      // typing underscores as spaces. Only trying the underscore-joined
      // form meant every space-containing username silently never matched
      // at all: no notification, no mention count, nothing.
      const joined = [slice.join('_'), slice.join(' ')];
      for (const candidate of joined) {
        if (!tried.has(candidate)) {
          tried.add(candidate);
          toLookUp.add(candidate);
        }
      }
    }
  }
  if (!toLookUp.size) return [];

  const usersR = await pool.query('SELECT id, username FROM users WHERE LOWER(username) IN ($1)', [
    Array.from(toLookUp),
  ]);
  return usersR.rows;
}

async function syncMentionsAndNotify(postId, mentionCandidates, actorId, actorUsername) {
  await pool.query('DELETE FROM post_mentions WHERE post_id = $1', [postId]);
  if (!mentionCandidates || !mentionCandidates.length) return;

  const matchedUsers = await resolveMentionUsernames(mentionCandidates);
  for (const u of matchedUsers) {
    await pool.query(
      `INSERT IGNORE INTO post_mentions (post_id, mentioned_user_id, mentioned_username)
       VALUES ($1,$2,$3)`,
      [postId, u.id, u.username]
    );
    if (u.id !== actorId) {
      await pool.query(
        `INSERT INTO notifications (id, user_id, type, payload) VALUES ($1,$2,'mention',$3)`,
        [
          uuidv4(),
          u.id,
          JSON.stringify({
            actor_id: actorId,
            actor_username: actorUsername,
            post_id: postId,
            message: `${actorUsername} mentioned you`,
          }),
        ]
      );
    }
  }
}

async function notifyTaggedUser(postId, taggedUserId, actorId, actorUsername) {
  if (!taggedUserId || taggedUserId === actorId) return;
  await pool.query(
    `INSERT INTO notifications (id, user_id, type, payload) VALUES ($1,$2,'tag',$3)`,
    [
      uuidv4(),
      taggedUserId,
      JSON.stringify({
        actor_id: actorId,
        actor_username: actorUsername,
        post_id: postId,
        message: `${actorUsername} tagged you in a post`,
      }),
    ]
  );
}

const POST_FORMAT_LABEL = {
  image: 'a picture',
  video: 'a video',
  audio: 'a voice note',
  text: 'a post',
};

// Delivers "X uploaded a picture" directly into the chat with each follower,
// as a system-style message (sender = the poster, message_type = 'post_share')
// carrying related_post_id so the client can render a tappable "View" that
// opens the post. Creates the 1-on-1 conversation with a follower if one
// doesn't already exist yet.
async function notifyFollowersOfNewPost(postId, posterId, posterUsername, postFormat) {
  try {
    const followersR = await pool.query(
      'SELECT follower_id FROM user_follows WHERE following_id = $1',
      [posterId]
    );
    if (!followersR.rows.length) return;

    const messageText = `${posterUsername} uploaded ${POST_FORMAT_LABEL[postFormat] || 'a post'}`;

    for (const { follower_id: followerId } of followersR.rows) {
      const existing = await pool.query(
        `SELECT cp1.conversation_id AS id
         FROM conversation_participants cp1
         JOIN conversation_participants cp2
           ON cp1.conversation_id = cp2.conversation_id AND cp2.user_id = $2
         WHERE cp1.user_id = $1
           AND (SELECT COUNT(*) FROM conversation_participants
                WHERE conversation_id = cp1.conversation_id) = 2
         LIMIT 1`,
        [posterId, followerId]
      );

      let convId = existing.rows[0]?.id;
      if (!convId) {
        convId = uuidv4();
        await pool.query('INSERT INTO conversations (id, created_by) VALUES ($1,$2)', [
          convId,
          posterId,
        ]);
        await pool.query(
          `INSERT IGNORE INTO conversation_participants (conversation_id, user_id)
           VALUES ($1,$2), ($1,$3)`,
          [convId, posterId, followerId]
        );
      }

      await pool.query(
        `INSERT INTO messages (id, conversation_id, sender_id, message_type, text_content, related_post_id, status)
         VALUES ($1,$2,$3,'post_share',$4,$5,'sent')`,
        [uuidv4(), convId, posterId, messageText, postId]
      );
    }
  } catch (e) {
    console.error('notifyFollowersOfNewPost error:', e.message);
  }
}

async function enrichPostsBase(posts, userId) {
  if (!posts.length) return [];
  const ids = posts.map((p) => p.id);

  const [mediaR, reactR, replyR, hashR, mentionR, repostR, bookmarkR] = await Promise.all([
    pool.query('SELECT * FROM media_files WHERE post_id IN ($1)', [ids]),
    pool.query(
      'SELECT post_id, reaction FROM post_reactions WHERE user_id = $1 AND post_id IN ($2)',
      [userId, ids]
    ),
    pool.query(
      `SELECT previous_post_id, COUNT(*) AS cnt FROM posts
       WHERE previous_post_id IN ($1) AND is_reply = TRUE GROUP BY previous_post_id`,
      [ids]
    ),
    pool.query('SELECT post_id, tag FROM post_hashtags WHERE post_id IN ($1)', [ids]),
    pool.query('SELECT post_id, mentioned_username FROM post_mentions WHERE post_id IN ($1)', [ids]),
    pool.query(
      `SELECT repost_of, COUNT(*) AS cnt FROM posts
       WHERE repost_of IN ($1) GROUP BY repost_of`,
      [ids]
    ),
    pool.query('SELECT post_id FROM post_bookmarks WHERE user_id = $1 AND post_id IN ($2)', [userId, ids]),
  ]);

  const mediaMap = {},
    reactionMap = {},
    replyMap = {},
    hashMap = {},
    mentionMap = {},
    repostMap = {},
    bookmarkSet = new Set(bookmarkR.rows.map((r) => r.post_id));
  for (const m of mediaR.rows) {
    if (!mediaMap[m.post_id]) mediaMap[m.post_id] = [];
    mediaMap[m.post_id].push(m);
  }
  for (const r of reactR.rows) reactionMap[r.post_id] = r.reaction;
  for (const r of replyR.rows) replyMap[r.previous_post_id] = r.cnt;
  for (const r of hashR.rows) {
    if (!hashMap[r.post_id]) hashMap[r.post_id] = [];
    hashMap[r.post_id].push(r.tag);
  }
  for (const r of mentionR.rows) {
    if (!mentionMap[r.post_id]) mentionMap[r.post_id] = [];
    mentionMap[r.post_id].push(r.mentioned_username);
  }
  for (const r of repostR.rows) repostMap[r.repost_of] = r.cnt;

  return posts.map((p) => ({
    ...p,
    media_files: mediaMap[p.id] || [],
    current_user_reaction: reactionMap[p.id] || null,
    reply_count: replyMap[p.id] || 0,
    hashtags: hashMap[p.id] || [],
    mentions: mentionMap[p.id] || [],
    repost_count: repostMap[p.id] || 0,
    is_bookmarked: bookmarkSet.has(p.id),
  }));
}

async function enrichPosts(posts, userId) {
  const base = await enrichPostsBase(posts, userId);
  const repostIds = Array.from(
    new Set(base.map((p) => p.repost_of).filter((x) => x && x !== null))
  );
  if (!repostIds.length) return base;

  const origR = await pool.query('SELECT * FROM posts WHERE id IN ($1)', [repostIds]);
  const enrichedOrig = await enrichPostsBase(origR.rows, userId);
  const origMap = {};
  for (const p of enrichedOrig) origMap[p.id] = p;

  return base.map((p) => ({
    ...p,
    repost_of_post: p.repost_of ? origMap[p.repost_of] || null : null,
  }));
}

const getUsername = async (userId) => {
  const r = await pool.query('SELECT username FROM users WHERE id = $1', [userId]);
  return r.rows[0]?.username || '';
};

router.get('/hashtags/trending', authMw, async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 20, 50);
  try {
    const r = await pool.query(
      'SELECT tag, usage_count FROM hashtags ORDER BY usage_count DESC, updated_at DESC LIMIT $1',
      [limit]
    );
    return res.json({ data: { result: r.rows } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

router.get('/hashtags/:tag', authMw, async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const offset = (page - 1) * 20;
  const tag = normalizeTag(req.params.tag);
  try {
    // Include replies/comments that used this hashtag too, not just
    // top-level posts — otherwise a tag used inside a comment is
    // discoverable in "trending" but never actually shows up when browsed.
    const r = await pool.query(
      `SELECT p.* FROM post_hashtags ph
       JOIN posts p ON p.id = ph.post_id
       WHERE ph.tag = $1 AND ((p.scheduled_at IS NULL AND p.is_published = TRUE) OR (p.scheduled_at IS NOT NULL AND p.scheduled_at <= NOW()))
       ORDER BY p.created_at DESC LIMIT 20 OFFSET $2`,
      [tag, offset]
    );
    const enriched = await enrichPosts(r.rows, req.user.id);
    return res.json({ data: { result: enriched, previous_posts_data: null, next_posts_data: null } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// GET /posts  (feed)
router.get('/', authMw, async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const feedType = req.query.feedType || 'latest';
  const q = (req.query.query || '').trim();
  const offset = (page - 1) * 20;

  let order = 'created_at DESC';
  if (feedType === 'popular' || feedType === 'most_liked') order = 'like_count DESC';
  if (feedType === 'most_shared') order = 'share_count DESC';
  if (feedType === 'most_commented') order = 'reply_count_calc DESC';
  // Trending = posts carrying the currently most-used hashtags, not a
  // generic engagement score — ties break by recency.
  if (feedType === 'trending') order = 'trend_score DESC, created_at DESC';

  const params = [20, offset];
  let extra = '';
  let join = '';
  let replyJoin = '';
  let selectCols = 'posts.*';
  const isHashtagSearch = Boolean(q && q.startsWith('#'));
  if (isHashtagSearch) {
    params.push(normalizeTag(q));
    join = ` JOIN post_hashtags ph ON ph.post_id = posts.id`;
    extra = ` AND ph.tag = $${params.length}`;
  } else if (q) {
    params.push(`%${q}%`);
    extra = ` AND text_content LIKE $${params.length}`;
  }

  try {
    if (feedType === 'most_commented') {
      selectCols = 'posts.*, COALESCE(rc.cnt,0) AS reply_count_calc';
      replyJoin = ` LEFT JOIN (
          SELECT previous_post_id, COUNT(*) AS cnt
          FROM posts
          WHERE is_reply = TRUE AND is_published = TRUE
          GROUP BY previous_post_id
        ) rc ON rc.previous_post_id = posts.id`;
    } else if (feedType === 'trending') {
      // A post's trend score is the highest usage_count among its own
      // hashtags — posts using a hashtag everyone's using right now rank
      // above posts with no hashtag or only rarely-used ones.
      selectCols = 'posts.*, COALESCE(th.trend_score,0) AS trend_score';
      replyJoin = ` LEFT JOIN (
          SELECT ph.post_id, MAX(h.usage_count) AS trend_score
          FROM post_hashtags ph
          JOIN hashtags h ON h.tag = ph.tag
          GROUP BY ph.post_id
        ) th ON th.post_id = posts.id`;
    }
    // A hashtag can be used inside a comment/reply, not just a top-level
    // post — when browsing that tag, surface those too instead of hiding
    // them (regular feed/text-search browsing still excludes replies).
    const replyFilter = isHashtagSearch ? '' : 'posts.is_reply = FALSE AND ';
    const r = await pool.query(
      `SELECT ${selectCols} FROM posts${join}${replyJoin}
       WHERE ${replyFilter}((posts.scheduled_at IS NULL AND posts.is_published = TRUE) OR (posts.scheduled_at IS NOT NULL AND posts.scheduled_at <= NOW()))${extra}
       ORDER BY ${order} LIMIT $1 OFFSET $2`,
      params
    );
    const enriched = await enrichPosts(r.rows, req.user.id);
    return res.json({ data: { result: enriched, previous_posts_data: null, next_posts_data: null } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// GET /posts/notifications
router.get('/notifications', authMw, async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const offset = (page - 1) * 20;
  try {
    const r = await pool.query(
      'SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20 OFFSET $2',
      [req.user.id, offset]
    );
    return res.json({
      data: { result: r.rows, previous_notifications_data: null, next_notifications_data: null },
    });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// GET /posts/notifications/unread-count — for a badge on the bell icon.
// read_at existed in the schema already but nothing ever set it, so every
// notification was permanently "unread" with no way to show a real count.
router.get('/notifications/unread-count', authMw, async (req, res) => {
  try {
    const r = await pool.query(
      'SELECT COUNT(*) AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL',
      [req.user.id]
    );
    return res.json({ data: { count: r.rows[0].count } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// PUT /posts/notifications/read — marks every one of this user's unread
// notifications as read (called when they open the notifications screen).
router.put('/notifications/read', authMw, async (req, res) => {
  try {
    await pool.query(
      'UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL',
      [req.user.id]
    );
    return res.json({ success: true });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// GET /posts/user/:userId
router.get('/user/:userId', authMw, async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const offset = (page - 1) * 20;
  try {
    const r = await pool.query(
      `SELECT * FROM posts
       WHERE sender_id = $1 AND is_reply = FALSE AND ((scheduled_at IS NULL AND is_published = TRUE) OR (scheduled_at IS NOT NULL AND scheduled_at <= NOW()))
       ORDER BY created_at DESC LIMIT 20 OFFSET $2`,
      [req.params.userId, offset]
    );
    const enriched = await enrichPosts(r.rows, req.user.id);
    return res.json({ data: { result: enriched, previous_posts_data: null, next_posts_data: null } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// GET /posts/:postId  (single post, e.g. deep-link from a notification)
router.get('/:postId', authMw, async (req, res) => {
  try {
    const r = await pool.query('SELECT * FROM posts WHERE id = $1', [req.params.postId]);
    if (!r.rows.length) return res.status(404).json({ errors: { detail: 'Post not found' } });
    const enriched = await enrichPosts(r.rows, req.user.id);
    return res.json({ data: enriched[0] });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// GET /posts/:postId/comments
router.get('/:postId/comments', authMw, async (req, res) => {
  try {
    const r = await pool.query(
      'SELECT * FROM posts WHERE is_reply = TRUE AND previous_post_id = $1 AND is_published = TRUE ORDER BY created_at DESC',
      [req.params.postId]
    );
    const enriched = await enrichPosts(r.rows, req.user.id);
    return res.json({ data: { result: enriched, previous_replies_data: null, next_replies_data: null } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// GET /posts/:postId/reactions
router.get('/:postId/reactions', authMw, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT pr.*, p.username FROM post_reactions pr
       LEFT JOIN profiles p ON p.user_id = pr.user_id
       WHERE pr.post_id = $1 ORDER BY pr.created_at DESC`,
      [req.params.postId]
    );
    return res.json({ data: r.rows });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// POST /posts/text
router.post('/text', authMw, async (req, res) => {
  const { textContent, backgroundColor, scheduledAt, taggedUser } = req.body;
  try {
    const username = await getUsername(req.user.id);
    const postId = uuidv4();
    await pool.query(
      `INSERT INTO posts (id, sender_id, sender_username, post_format, text_content, background_color, is_reply, is_published, scheduled_at, tagged_user_id)
       VALUES ($1,$2,$3,'text',$4,$5,FALSE,TRUE,$6,$7)`,
      [postId, req.user.id, username, textContent || '', backgroundColor || null, scheduledAt || null, taggedUser || null]
    );
    const post = (await pool.query('SELECT * FROM posts WHERE id = $1', [postId])).rows[0];
    await syncHashtags(post.id, extractHashtags(textContent));
    await syncMentionsAndNotify(post.id, extractMentionCandidates(textContent), req.user.id, username);
    await notifyTaggedUser(post.id, taggedUser, req.user.id, username);
    await notifyFollowersOfNewPost(post.id, req.user.id, username, 'text');
    return res.status(201).json({ data: { ...post, media_files: [] } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// POST /posts/image  (Flutter uploads to Cloudinary and passes imageUrls)
router.post('/image', authMw, async (req, res) => {
  const { caption, imageUrls, scheduledAt, taggedUser } = req.body;
  try {
    const username = await getUsername(req.user.id);
    const postId = uuidv4();
    await pool.query(
      `INSERT INTO posts (id, sender_id, sender_username, post_format, text_content, is_reply, is_published, scheduled_at, tagged_user_id)
       VALUES ($1,$2,$3,'image',$4,FALSE,TRUE,$5,$6)`,
      [postId, req.user.id, username, caption || '', scheduledAt || null, taggedUser || null]
    );
    const post = (await pool.query('SELECT * FROM posts WHERE id = $1', [postId])).rows[0];
    const mediaFiles = [];
    for (const url of imageUrls || []) {
      const mediaId = uuidv4();
      await pool.query(
        'INSERT INTO media_files (id, post_id, media_type, image_file) VALUES ($1,$2,$3,$4)',
        [mediaId, post.id, 'image', url]
      );
      mediaFiles.push((await pool.query('SELECT * FROM media_files WHERE id = $1', [mediaId])).rows[0]);
    }
    await syncHashtags(post.id, extractHashtags(caption));
    await syncMentionsAndNotify(post.id, extractMentionCandidates(caption), req.user.id, username);
    await notifyTaggedUser(post.id, taggedUser, req.user.id, username);
    await notifyFollowersOfNewPost(post.id, req.user.id, username, 'image');
    return res.status(201).json({ data: { ...post, media_files: mediaFiles } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// POST /posts/audio
router.post('/audio', authMw, async (req, res) => {
  const { audioUrl, caption, scheduledAt, taggedUser } = req.body;
  try {
    const username = await getUsername(req.user.id);
    const postId = uuidv4();
    await pool.query(
      `INSERT INTO posts (id, sender_id, sender_username, post_format, text_content, audio_content, is_reply, is_published, scheduled_at, tagged_user_id)
       VALUES ($1,$2,$3,'audio',$4,$5,FALSE,TRUE,$6,$7)`,
      [postId, req.user.id, username, caption || '', audioUrl, scheduledAt || null, taggedUser || null]
    );
    const post = (await pool.query('SELECT * FROM posts WHERE id = $1', [postId])).rows[0];
    const mediaId = uuidv4();
    await pool.query(
      'INSERT INTO media_files (id, post_id, media_type, audio_file) VALUES ($1,$2,$3,$4)',
      [mediaId, post.id, 'audio', audioUrl]
    );
    const media = (await pool.query('SELECT * FROM media_files WHERE id = $1', [mediaId])).rows[0];
    await syncHashtags(post.id, extractHashtags(caption));
    await syncMentionsAndNotify(post.id, extractMentionCandidates(caption), req.user.id, username);
    await notifyTaggedUser(post.id, taggedUser, req.user.id, username);
    await notifyFollowersOfNewPost(post.id, req.user.id, username, 'audio');
    return res.status(201).json({ data: { ...post, media_files: [media] } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// POST /posts/video
router.post('/video', authMw, async (req, res) => {
  const { videoUrl, caption, scheduledAt, taggedUser } = req.body;
  try {
    const username = await getUsername(req.user.id);
    const postId = uuidv4();
    await pool.query(
      `INSERT INTO posts (id, sender_id, sender_username, post_format, text_content, video_content, is_reply, is_published, scheduled_at, tagged_user_id)
       VALUES ($1,$2,$3,'video',$4,$5,FALSE,TRUE,$6,$7)`,
      [postId, req.user.id, username, caption || '', videoUrl, scheduledAt || null, taggedUser || null]
    );
    const post = (await pool.query('SELECT * FROM posts WHERE id = $1', [postId])).rows[0];
    const mediaId = uuidv4();
    await pool.query(
      'INSERT INTO media_files (id, post_id, media_type, video_file) VALUES ($1,$2,$3,$4)',
      [mediaId, post.id, 'video', videoUrl]
    );
    const media = (await pool.query('SELECT * FROM media_files WHERE id = $1', [mediaId])).rows[0];
    await syncHashtags(post.id, extractHashtags(caption));
    await syncMentionsAndNotify(post.id, extractMentionCandidates(caption), req.user.id, username);
    await notifyTaggedUser(post.id, taggedUser, req.user.id, username);
    await notifyFollowersOfNewPost(post.id, req.user.id, username, 'video');
    return res.status(201).json({ data: { ...post, media_files: [media] } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// POST /posts/:postId/comments
router.post('/:postId/comments', authMw, async (req, res) => {
  const { comment, audioUrl, parentCommentId } = req.body;
  const postId = req.params.postId;
  try {
    const username = await getUsername(req.user.id);
    // parentCommentId threads this under a specific comment (shown nested,
    // collapsible) rather than as another flat top-level comment on the
    // post — null means a plain top-level comment, same as before this
    // existed. Only trusted if it's actually a comment on this same post.
    let parentId = null;
    if (parentCommentId) {
      const parentR = await pool.query(
        'SELECT id FROM posts WHERE id = $1 AND previous_post_id = $2 AND is_reply = TRUE',
        [parentCommentId, postId]
      );
      parentId = parentR.rows[0]?.id || null;
    }
    const commentId = uuidv4();
    await pool.query(
      `INSERT INTO posts (id, sender_id, sender_username, post_format, text_content, audio_content, is_reply, previous_post_id, parent_comment_id, is_published)
       VALUES ($1,$2,$3,$4,$5,$6,TRUE,$7,$8,TRUE)`,
      [commentId, req.user.id, username,
       audioUrl ? 'audio' : 'text',
       comment || '',
       audioUrl || null,
       postId,
       parentId]
    );
    const created = (await pool.query('SELECT * FROM posts WHERE id = $1', [commentId])).rows[0];
    await syncHashtags(created.id, extractHashtags(comment));
    await syncMentionsAndNotify(created.id, extractMentionCandidates(comment), req.user.id, username);
    // Notify post owner (not self)
    const postR = await pool.query('SELECT sender_id FROM posts WHERE id=$1', [postId]);
    const ownerId = postR.rows[0]?.sender_id;
    if (ownerId && ownerId !== req.user.id) {
      await pool.query(
        `INSERT INTO notifications (id, user_id, type, payload) VALUES ($1,$2,'comment',$3)`,
        [uuidv4(), ownerId, JSON.stringify({ actor_id: req.user.id, actor_username: username, post_id: postId, message: `${username} commented on your post` })]
      );
    }
    return res.status(201).json({ data: created });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

router.put('/:postId/comments/:commentId', authMw, async (req, res) => {
  const { comment } = req.body;
  try {
    const username = await getUsername(req.user.id);
    const r = await pool.query(
      `UPDATE posts SET text_content = $1
       WHERE id = $2 AND sender_id = $3 AND is_reply = TRUE AND previous_post_id = $4`,
      [comment || '', req.params.commentId, req.user.id, req.params.postId]
    );
    if (!r.rowCount) return res.status(404).json({ errors: { detail: 'Comment not found' } });
    const updated = (await pool.query('SELECT * FROM posts WHERE id = $1', [req.params.commentId])).rows[0];
    await syncHashtags(updated.id, extractHashtags(comment));
    await syncMentionsAndNotify(updated.id, extractMentionCandidates(comment), req.user.id, username);
    return res.json({ data: updated });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

router.post('/:postId/repost', authMw, async (req, res) => {
  const { comment, scheduledAt } = req.body;
  try {
    const username = await getUsername(req.user.id);
    // Reposting a repost collapses to the root original (same as retweeting
    // a retweet on Twitter) instead of nesting — otherwise the UI can only
    // ever show one level deep and the real original content gets buried.
    const targetR = await pool.query('SELECT repost_of FROM posts WHERE id = $1', [
      req.params.postId,
    ]);
    const targetPostId = targetR.rows[0]?.repost_of || req.params.postId;
    const postId = uuidv4();
    await pool.query(
      `INSERT INTO posts (id, sender_id, sender_username, post_format, text_content, is_reply, is_published, scheduled_at, repost_of)
       VALUES ($1,$2,$3,'repost',$4,FALSE,TRUE,$5,$6)`,
      [postId, req.user.id, username, comment || '', scheduledAt || null, targetPostId]
    );
    const post = (await pool.query('SELECT * FROM posts WHERE id = $1', [postId])).rows[0];
    await syncHashtags(post.id, extractHashtags(comment));
    await syncMentionsAndNotify(post.id, extractMentionCandidates(comment), req.user.id, username);
    const enriched = await enrichPosts([post], req.user.id);
    return res.status(201).json({ data: enriched[0] });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// POST /posts/:postId/react
router.post('/:postId/react', authMw, async (req, res) => {
  const { reaction } = req.body;
  const postId = req.params.postId;
  try {
    const ex = await pool.query(
      'SELECT reaction FROM post_reactions WHERE post_id = $1 AND user_id = $2',
      [postId, req.user.id]
    );
    const wasReacted = ex.rows.length > 0 && ex.rows[0].reaction === reaction;
    if (wasReacted) {
      await pool.query(
        'DELETE FROM post_reactions WHERE post_id = $1 AND user_id = $2',
        [postId, req.user.id]
      );
    } else {
      await pool.query(
        `INSERT INTO post_reactions (id, post_id, user_id, reaction) VALUES ($1,$2,$3,$4)
         ON DUPLICATE KEY UPDATE reaction = VALUES(reaction)`,
        [uuidv4(), postId, req.user.id, reaction]
      );
      // Notify post owner (not self)
      const postR = await pool.query('SELECT sender_id FROM posts WHERE id=$1', [postId]);
      const ownerId = postR.rows[0]?.sender_id;
      if (ownerId && ownerId !== req.user.id) {
        const actorP = await pool.query('SELECT username FROM profiles WHERE user_id=$1', [req.user.id]);
        const actorUsername = actorP.rows[0]?.username || 'Someone';
        await pool.query(
          `INSERT INTO notifications (id, user_id, type, payload) VALUES ($1,$2,'reaction',$3)`,
          [uuidv4(), ownerId, JSON.stringify({ actor_id: req.user.id, actor_username: actorUsername, post_id: postId, reaction, message: `${actorUsername} reacted ${reaction} to your post` })]
        );
      }
    }
    const cnt = await pool.query(
      'SELECT COUNT(*) AS count FROM post_reactions WHERE post_id = $1',
      [postId]
    );
    await pool.query('UPDATE posts SET like_count = $1 WHERE id = $2', [cnt.rows[0].count, postId]);
    return res.status(201).json({ message: 'Reaction updated', data: {} });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// POST /posts/:postId/bookmark — save a post
router.post('/:postId/bookmark', authMw, async (req, res) => {
  try {
    await pool.query(
      'INSERT IGNORE INTO post_bookmarks (post_id, user_id) VALUES ($1,$2)',
      [req.params.postId, req.user.id]
    );
    return res.status(201).json({ success: true });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// DELETE /posts/:postId/bookmark — unsave a post
router.delete('/:postId/bookmark', authMw, async (req, res) => {
  try {
    await pool.query(
      'DELETE FROM post_bookmarks WHERE post_id = $1 AND user_id = $2',
      [req.params.postId, req.user.id]
    );
    return res.json({ success: true });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// GET /posts/bookmarks — this user's saved posts, newest-saved first
router.get('/bookmarks/mine', authMw, async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const offset = (page - 1) * 20;
  try {
    const r = await pool.query(
      `SELECT p.* FROM post_bookmarks b
       JOIN posts p ON p.id = b.post_id
       WHERE b.user_id = $1
       ORDER BY b.created_at DESC
       LIMIT 20 OFFSET $2`,
      [req.user.id, offset]
    );
    const enriched = await enrichPosts(r.rows, req.user.id);
    return res.json({ data: { result: enriched } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// POST /posts/:postId/share
router.post('/:postId/share', authMw, async (req, res) => {
  try {
    const postId = req.params.postId;
    const username = await getUsername(req.user.id);
    // Increment share count and create a repost entry so it appears in the sharer's feed
    await pool.query('UPDATE posts SET share_count = share_count + 1 WHERE id = $1', [postId]);
    const already = await pool.query(
      `SELECT id FROM posts WHERE sender_id = $1 AND repost_of = $2 AND post_format = 'repost' LIMIT 1`,
      [req.user.id, postId]
    );
    if (!already.rows.length) {
      await pool.query(
        `INSERT INTO posts (id, sender_id, sender_username, post_format, text_content, is_reply, is_published, repost_of)
         VALUES ($1,$2,$3,'repost','',FALSE,TRUE,$4)`,
        [uuidv4(), req.user.id, username, postId]
      );
    }
    return res.status(201).json({ message: 'Post shared', data: {} });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// POST /posts/:postId/view — records a distinct-viewer impression. Safe to
// call repeatedly for the same viewer (INSERT IGNORE keeps view_count as a
// count of unique people, not raw page-loads).
router.post('/:postId/view', authMw, async (req, res) => {
  try {
    const inserted = await pool.query(
      'INSERT IGNORE INTO post_views (post_id, user_id) VALUES ($1,$2)',
      [req.params.postId, req.user.id]
    );
    const isNewView = inserted.rowCount > 0;
    if (isNewView) {
      await pool.query('UPDATE posts SET view_count = view_count + 1 WHERE id = $1', [req.params.postId]);
    }
    return res.status(201).json({ message: 'View recorded', data: { newView: isNewView } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

// DELETE /posts/:postId
// GET /posts/scheduled/mine — this user's own not-yet-published scheduled
// posts (the main feed and /posts/user/:id both exclude these on purpose).
router.get('/scheduled/mine', authMw, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT * FROM posts
       WHERE sender_id = $1 AND scheduled_at IS NOT NULL AND scheduled_at > NOW()
       ORDER BY scheduled_at ASC`,
      [req.user.id]
    );
    const enriched = await enrichPosts(r.rows, req.user.id);
    return res.json({ data: { result: enriched } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

router.delete('/:postId', authMw, async (req, res) => {
  try {
    await pool.query(
      'DELETE FROM posts WHERE id = $1 AND sender_id = $2',
      [req.params.postId, req.user.id]
    );
    return res.json({ message: 'Post deleted successfully', data: {} });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

module.exports = router;
