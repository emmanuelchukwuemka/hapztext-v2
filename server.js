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
// The dashboard's own JS calls its API at the absolute path "/api/admin/...".
// Passenger forwards the mount prefix unstripped, so on a path-mounted
// deployment (BASE_PATH set) the inner app only ever sees that prefix
// already removed — i.e. "/admin/..." — while on a root-mounted deployment
// (BASE_PATH unset) it sees the untouched "/api/admin/...". Static files are
// registered *before* the API router at this same path (not a separate one)
// so the dashboard's own login-page HTML/JS/CSS load without hitting the
// router's blanket auth middleware — express.static calls next() for any
// path that isn't a real file on disk, which is every actual API route.
const adminMountPath = process.env.BASE_PATH ? '/admin' : '/api/admin';
app.use(adminMountPath, express.static(path.join(__dirname, 'public/admin')));
app.use(adminMountPath, require('./routes/admin'));

app.use((err, req, res, _next) => {
  console.error(err);
  res.status(500).json({ errors: { detail: err.message || 'Internal server error' } });
});

// Path-mounted deployments (e.g. cPanel's Passenger serving this app at
// tizaah.com/api instead of its own subdomain) forward the request with the
// mount prefix still in req.url — Passenger doesn't strip it for Node apps —
// so every route above would 404 unless this app is itself mounted under
// that same prefix. BASE_PATH is empty (root-mounted) everywhere else.
const rootApp = express();
rootApp.use(process.env.BASE_PATH || '/', app);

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

const PORT = process.env.PORT || 3000;
initializeDatabase().then(() => {
  httpServer.listen(PORT, () => console.log(`Hapzo backend running on port ${PORT}`));
});
