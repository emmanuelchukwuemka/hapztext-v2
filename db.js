const mysql = require('mysql2/promise');

const rawPool = mysql.createPool({
  host: process.env.DB_HOST,
  port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  // Deliberately NOT dateStrings:true — routes were written against pg,
  // which hands back real Date objects for timestamp columns (e.g.
  // admin.js calls .toISOString() on a fetched date), so mysql2 needs to
  // do the same rather than returning DATETIME columns as plain strings.
  // Every route was written assuming an UPDATE's row count tells you
  // whether its WHERE clause *matched* (pg's behavior) — used repeatedly to
  // distinguish "not found" from "found but outside some window" etc.
  // MySQL's default instead counts only rows actually *changed*, which
  // would silently misreport "not found" whenever an update happens to set
  // a column to the value it already had. FOUND_ROWS switches affectedRows
  // back to match-counting so every one of those existing checks holds.
  flags: ['FOUND_ROWS'],
  // pg returns real JS booleans for boolean columns; mysql2 returns
  // TINYINT(1) (what MySQL's BOOLEAN actually is) as the number 0/1 by
  // default. Routes compare fetched flags with === true/!== true (e.g.
  // adminAuth.js's `is_admin !== true`), which a 1/0 number would always
  // fail, so every boolean column is cast back to a real boolean here.
  //
  // pg also auto-parses json/jsonb columns into real JS objects; mysql2
  // hands back a JSON column's raw text instead. adminAuth.js indexes
  // straight into admin_permissions as an object (`permissions[flag]`),
  // which a string would silently make always-undefined (every permission
  // check would fail closed) — so JSON columns are parsed back here too.
  typeCast: (field, next) => {
    if (field.type === 'TINY' && field.length === 1) {
      const s = field.string();
      return s === null ? null : s === '1';
    }
    if (field.type === 'JSON') {
      // Explicit utf8: mysql2 otherwise decodes JSON columns as binary, which
      // garbles emoji and accented characters.
      const s = field.string('utf8');
      return s === null ? null : JSON.parse(s);
    }
    return next();
  },
});

// Every route was written against pg's query shape — $1,$2,... placeholders
// and a {rows, rowCount} result — rather than mysql2's native `?`
// placeholders and [rows, fields] tuples. Translating every call site's
// placeholders AND result-destructuring by hand across ~4500 lines of
// routes would be the same mechanical change repeated hundreds of times, so
// instead pool.query() here does both translations itself: convert $n ->
// ? (indexing into params in the order each $n actually appears, so a
// reused $1 still maps back to the same value), then reshape mysql2's
// response into the {rows, rowCount, insertId} shape callers already expect.
// Callers still need their own per-query fixes for things with no mechanical
// equivalent (RETURNING, ON CONFLICT, ILIKE, INTERVAL literals, etc).
function toPgParams(sql, params) {
  if (!params || params.length === 0) return { sql, values: [] };
  const values = [];
  const converted = sql.replace(/\$(\d+)/g, (_, n) => {
    values.push(params[Number(n) - 1]);
    return '?';
  });
  return { sql: converted, values };
}

async function query(sql, params) {
  const { sql: converted, values } = toPgParams(sql, params);
  const [result] = await rawPool.query(converted, values);
  if (Array.isArray(result)) {
    return { rows: result, rowCount: result.length };
  }
  return {
    rows: [],
    rowCount: result.affectedRows,
    insertId: result.insertId,
  };
}

// MySQL has no "CREATE INDEX IF NOT EXISTS" (unlike CREATE TABLE/ALTER TABLE
// ADD COLUMN/DROP TRIGGER, which all support IF [NOT] EXISTS directly), so
// schema.sql can't be run as one multi-statement block the way the old
// Postgres pool.query(schemaSql) call did — one duplicate-index error would
// abort every statement after it on the 2nd+ boot. Instead we split on ';'
// (after stripping '--' comments, since a couple of them contain a literal
// semicolon in the English sentence) and run each statement separately,
// swallowing only the specific "already exists" errors that the dropped
// IF [NOT] EXISTS guards would otherwise have suppressed.
const IGNORABLE_ERRNOS = new Set([
  1061, // ER_DUP_KEYNAME — CREATE INDEX on an index that already exists
  1050, // ER_TABLE_EXISTS_ERROR
  1060, // ER_DUP_FIELDNAME
]);

async function runSchema(schemaSql) {
  const statements = schemaSql
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const statement of statements) {
    try {
      await rawPool.query(statement);
    } catch (err) {
      if (IGNORABLE_ERRNOS.has(err.errno)) continue;
      throw err;
    }
  }
}

module.exports = { query, runSchema, raw: rawPool };
