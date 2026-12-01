const router = require('express').Router();
const pool = require('../db');
const authMw = require('../middleware/auth');

// GET /emojis — the chat composer's emoji picker. Replaces the old bundled
// asset list so admins can add/rename/blur/remove entries without a release.
// ?category=reaction returns only the curated reaction set (comment/post
// reaction picker) instead of the full chat library.
router.get('/', authMw, async (req, res) => {
  const category = req.query.category;
  try {
    const r = await pool.query(
      `SELECT id, name, image_url, category FROM emojis
       WHERE is_blurred = FALSE AND ($1::text IS NULL OR category = $1)
       ORDER BY name ASC`,
      [category || null]
    );
    return res.json({ data: { result: r.rows } });
  } catch (e) {
    return res.status(500).json({ errors: { detail: e.message } });
  }
});

module.exports = router;
