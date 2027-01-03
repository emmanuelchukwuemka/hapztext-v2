require('dotenv').config();
const express = require('express');
const cors = require('cors');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server: SocketIOServer } = require('socket.io');

const app = express();
// Render (and most PaaS) terminate TLS at their own proxy and forward plain
// HTTP internally — without this, req.protocol always reports 'http' even
// for a real https:// client connection, so routes/media.js was building
// http:// URLs. Android blocks cleartext http:// by default on recent
// targetSdk, so every uploaded image/video/audio would eventually fail to
// *display* even though the upload itself succeeded.
app.set('trust proxy', 1);
app.use(cors());
// 100mb (not 50mb) — /media/upload now carries every file the app sends
// (images/video/audio/documents) as base64 JSON, which inflates the raw
// file size by ~33%, so the old 50mb cap left too little headroom for video.
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ extended: true, limit: '100mb' }));

app.get('/health', (_, res) => res.json({ status: 'ok', ts: new Date().toISOString() }));

app.use('/auth', require('./routes/auth'));
app.use('/posts', require('./routes/posts'));
app.use('/people', require('./routes/people'));
app.use('/conversations', require('./routes/conversations'));
app.use('/profiles', require('./routes/profiles'));
app.use('/streams', require('./routes/streams'));
app.use('/rtc', require('./routes/rtc'));
app.use('/events', require('./routes/events'));
app.use('/stickers', require('./routes/stickers'));
app.use('/emojis', require('./routes/emojis'));
app.use('/media', require('./routes/media'));
app.use('/reports', require('./routes/reports'));
// Static files are registered *before* the API router at this same path (not
// a separate one) so the dashboard's own login-page HTML/JS/CSS load without
// hitting the router's blanket auth middleware — express.static calls
// next() for any path that isn't a real file on disk, which is every actual
// API route (the dashboard's own JS calls its API at the absolute path
// "/api/admin/...", which the rootApp middleware below normalizes down to
// "/admin/..." before it ever reaches here).
app.use('/admin', express.static(path.join(__dirname, 'public/admin')));
app.use('/admin', require('./routes/admin'));

app.use((err, req, res, _next) => {
  console.error(err);
  res.status(500).json({ errors: { detail: err.message || 'Internal server error' } });
});

// This one app answers at two different Passenger mounts on the same cPanel
// vhost — tizaah.com/api/* (the general REST API, matching the Flutter
// client's BACKEND_URL) and tizaah.com/admin/* (the dashboard) — and
// Passenger forwards requests with whichever mount prefix matched still
// present in req.url instead of stripping it. Stripping a leading "/api"
// here (and only that — "/admin" requests pass through untouched, already
// matching the routes above) lets one codebase serve both mounts correctly,
// and also happens to keep working unmodified on a plain root-mounted
// deployment (e.g. Render), where the dashboard's own "/api/admin/..."
// fetches arrive as that literal, real path with nothing to strip from the
// rest of the routes.
const rootApp = express();
rootApp.use((req, _res, next) => {
  if (req.url === '/api' || req.url.startsWith('/api/')) {
    req.url = req.url.slice(4) || '/';
  }
  next();
});
rootApp.use(app);

const pool = require('./db');

async function initializeDatabase() {
  try {
    const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf-8');
    await pool.runSchema(schemaSql);
    console.log('Successfully verified database schema from schema.sql');
  } catch (err) {
    console.error('Error initializing database schema:', err);
  }
}

const httpServer = http.createServer(rootApp);
const io = new SocketIOServer(httpServer, { cors: { origin: '*' } });
require('./realtime/livestream')(io);
require('./realtime/presence').attach(io);

// Socket.IO hooks the HTTP server directly, ahead of rootApp, so it never sees
// the "/api" stripping above and ignores /api/socket.io on the cPanel mount.
// Normalize that one path first, for both plain requests and WebSocket
// upgrades. Must stay after the SocketIOServer is created: it re-registers the
// existing 'request' listeners, and these have to run before its own.
const stripSocketMount = (req) => {
  if (req.url.startsWith('/api/socket.io')) req.url = req.url.slice(4);
};
httpServer.prependListener('request', stripSocketMount);
httpServer.prependListener('upgrade', stripSocketMount);

const PORT = process.env.PORT || 3000;
initializeDatabase().then(() => {
  httpServer.listen(PORT, () => console.log(`Hapzo backend running on port ${PORT}`));
});
