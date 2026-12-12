'use strict';

// MyCast server: serves the phone/TV pages, serves your own video files
// (with seeking and subtitles), accepts uploads from the phone, and relays
// WebSocket messages between clients with role=phone and clients with role=tv.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { pipeline } = require('stream');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

// One or more folders with your videos, separated by ":" (";" on Windows).
// Uploads from the phone go into the first one.
const MEDIA_DIRS = (process.env.MEDIA_DIR || path.join(__dirname, 'media'))
  .split(path.delimiter)
  .filter(Boolean)
  .map((d) => path.resolve(d.replace(/^~(?=$|[\\/])/, os.homedir())));

const ROUTES = {
  '/': 'index.html',
  '/phone.html': 'index.html', // old address of the remote (saved bookmarks / home-screen icons)
  '/tv': 'tv.html',
};

// The original version (videos go through this server, see docs/classic.md) lives on
// under /classic. It is kept outside public/ so static hosts do not publish it.
const CLASSIC_DIR = path.join(__dirname, 'classic');
const CLASSIC_ROUTES = {
  '/classic': 'phone.html',
  '/classic/': 'phone.html',
  '/classic/tv': 'tv.html',
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
};

const VIDEO_EXT = new Set(['.mp4', '.m4v', '.webm', '.mkv', '.mov']);
const SUB_EXT = new Set(['.srt', '.vtt']);
const SKIP_DIRS = new Set(['node_modules', 'Android', '$RECYCLE.BIN', 'System Volume Information']);
const MAX_ITEMS = 2000;
const MAX_DEPTH = 4;

// ---------- Helpers ----------

function sendError(res, code, text) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text + '\n');
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

// Joins root + rel and refuses anything that escapes root or touches hidden files.
function safeJoin(root, rel) {
  if (rel.indexOf('\0') !== -1) return null;
  if (rel.split(/[\\/]/).some((seg) => seg.startsWith('.'))) return null;
  const full = path.join(root, rel);
  return full.startsWith(root + path.sep) ? full : null;
}

function encodeRel(rel) {
  return rel.split(path.sep).map(encodeURIComponent).join('/');
}

// Writes the response head for a (possibly ranged) request of a `size`-byte body.
// Returns { start, end } (inclusive) for the bytes to send, or null if the response is already finished.
function writeRangeHead(req, res, size, contentType) {
  const headers = {
    'Content-Type': contentType || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  };
  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = req.headers.range;
  if (range && size > 0) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m && (m[1] !== '' || m[2] !== '')) {
      if (m[1] === '') {
        start = Math.max(0, size - Number(m[2]));
      } else {
        start = Number(m[1]);
        if (m[2] !== '') end = Math.min(Number(m[2]), size - 1);
      }
    }
    if (!m || start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size });
      res.end();
      return null;
    }
    status = 206;
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  }
  headers['Content-Length'] = size === 0 ? 0 : end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || size === 0) {
    res.end();
    return null;
  }
  return { start, end };
}

// Streams a file, honouring HTTP Range requests so the TV can seek in big videos.
function sendFile(req, res, filePath) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) return sendError(res, 404, 'Not found');
    const range = writeRangeHead(req, res, stat.size, MIME[extOf(filePath)]);
    if (!range) return;
    fs.createReadStream(filePath, range)
      .on('error', () => res.destroy())
      .pipe(res);
  });
}

// ---------- Static pages ----------

function serveStatic(req, res, pathname) {
  const filePath = safeJoin(PUBLIC_DIR, ROUTES[pathname] || pathname);
  if (!filePath) return sendError(res, 403, 'Forbidden');
  sendFile(req, res, filePath);
}

// ---------- Media library ----------

function extOf(name) {
  return path.extname(name).toLowerCase();
}

// Finds the subtitle for a video in the same folder:
// "Movie.srt" / "Movie.si.srt" match "Movie.mp4"; if the folder has exactly one video
// and one subtitle file, they are paired even when the names differ.
function findSubtitle(videoName, fileNames, videoCount) {
  const base = videoName.slice(0, -extOf(videoName).length).toLowerCase();
  const subs = fileNames.filter((n) => SUB_EXT.has(extOf(n)) && !n.startsWith('.'));
  const matches = subs.filter((n) => n.toLowerCase().startsWith(base)).sort((a, b) => a.length - b.length);
  if (matches.length) return matches[0];
  if (videoCount === 1 && subs.length === 1) return subs[0];
  return null;
}

async function walk(rootIndex, root, dir, depth, out) {
  if (out.length >= MAX_ITEMS || depth > MAX_DEPTH) return;
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (e) {
    return;
  }
  const files = [];
  const dirs = [];
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    let isDir = e.isDirectory();
    let isFile = e.isFile();
    if (e.isSymbolicLink()) {
      try {
        const st = await fs.promises.stat(path.join(dir, e.name));
        isDir = st.isDirectory();
        isFile = st.isFile();
      } catch (err) {
        continue;
      }
    }
    if (isDir && !SKIP_DIRS.has(e.name)) dirs.push(e.name);
    else if (isFile) files.push(e.name);
  }

  const videos = files.filter((n) => VIDEO_EXT.has(extOf(n)));
  for (const name of videos) {
    if (out.length >= MAX_ITEMS) return;
    const full = path.join(dir, name);
    let st;
    try { st = await fs.promises.stat(full); } catch (e) { continue; }
    const sub = findSubtitle(name, files, videos.length);
    const rel = path.relative(root, full);
    out.push({
      name: name,
      folder: path.relative(root, dir),
      size: st.size,
      mtime: st.mtimeMs,
      url: '/media/' + rootIndex + '/' + encodeRel(rel),
      subtitle: sub ? '/subs/' + rootIndex + '/' + encodeRel(path.relative(root, path.join(dir, sub))) : null,
      deletable: rootIndex === 0,
    });
  }
  for (const d of dirs) await walk(rootIndex, root, path.join(dir, d), depth + 1, out);
}

async function listMedia(req, res) {
  const items = [];
  for (let i = 0; i < MEDIA_DIRS.length; i++) await walk(i, MEDIA_DIRS[i], MEDIA_DIRS[i], 0, items);
  items.sort((a, b) => b.mtime - a.mtime);
  sendJson(res, 200, { items, truncated: items.length >= MAX_ITEMS });
}

// "/media/<rootIndex>/<relative path>" -> absolute file path, or null.
function resolveMedia(rest) {
  const m = /^(\d+)\/(.+)$/.exec(rest);
  if (!m) return null;
  const root = MEDIA_DIRS[Number(m[1])];
  return root ? safeJoin(root, m[2]) : null;
}

function serveMedia(req, res, rest) {
  const file = resolveMedia(rest);
  if (!file || !VIDEO_EXT.has(extOf(file))) return sendError(res, 404, 'Not found');
  sendFile(req, res, file);
}

function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.slice(2).toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.slice(2)).swap16().toString('utf16le');
  return buf.toString('utf8').replace(/^﻿/, '');
}

// Browsers only understand WebVTT, so .srt files are converted on the fly.
function toVtt(text, ext) {
  text = text.replace(/\r\n?/g, '\n');
  if (ext === '.vtt') return /^WEBVTT/.test(text) ? text : 'WEBVTT\n\n' + text;
  return 'WEBVTT\n\n' + text.replace(/(\d+:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
}

function serveSubs(req, res, rest) {
  const file = resolveMedia(rest);
  const ext = file ? extOf(file) : '';
  if (!SUB_EXT.has(ext)) return sendError(res, 404, 'Not found');
  fs.stat(file, (err, st) => {
    if (err || !st.isFile() || st.size > 10 * 1024 * 1024) return sendError(res, 404, 'Not found');
    fs.readFile(file, (err2, buf) => {
      if (err2) return sendError(res, 404, 'Not found');
      const body = toVtt(decodeText(buf), ext);
      res.writeHead(200, {
        'Content-Type': 'text/vtt; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    });
  });
}

// ---------- Upload from phone ----------

function cleanFileName(raw) {
  return path.basename(String(raw || '').replace(/\\/g, '/'))
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_')
    .replace(/^[.\s]+/, '')
    .trim()
    .slice(0, 200);
}

function uniquePath(dir, name) {
  const ext = extOf(name);
  const base = name.slice(0, name.length - ext.length);
  let candidate = path.join(dir, name);
  for (let i = 1; fs.existsSync(candidate); i++) candidate = path.join(dir, base + ' (' + i + ')' + ext);
  return candidate;
}

function upload(req, res, url) {
  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST' });
    return res.end();
  }
  const name = cleanFileName(url.searchParams.get('name'));
  const ext = extOf(name);
  if (!name || name === ext) return sendError(res, 400, 'Missing file name');
  if (!VIDEO_EXT.has(ext) && !SUB_EXT.has(ext)) {
    req.resume();
    return sendError(res, 415, 'Only ' + Array.from(VIDEO_EXT).concat(Array.from(SUB_EXT)).join(', ') + ' files');
  }
  const dir = MEDIA_DIRS[0];
  const tmp = path.join(dir, '.upload-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.part');

  pipeline(req, fs.createWriteStream(tmp), (err) => {
    if (err) {
      fs.unlink(tmp, () => {});
      console.log('[upload] failed: ' + name + ' (' + err.message + ')');
      if (!res.headersSent && !res.destroyed) sendError(res, 500, 'Upload failed');
      return;
    }
    const target = uniquePath(dir, name);
    fs.rename(tmp, target, (err2) => {
      if (err2) {
        fs.unlink(tmp, () => {});
        return sendError(res, 500, 'Could not save file');
      }
      console.log('[upload] saved ' + target);
      sendJson(res, 201, { name: path.basename(target) });
    });
  });
}

// ---------- Send to TV: resumable upload that plays while it uploads ----------
// Works like Chromecast: the phone hands the video to the server, and the TV plays it
// from the server. The phone uploads in chunks; the TV can start right away, and the
// chunks the TV needs next are uploaded first. If the phone locks, the upload pauses
// and later resumes where it stopped. Once it reaches 100% the phone is not needed.

const TRANSFER_CHUNK_MAX = 8 * 1024 * 1024;
const READ_CHUNK = 1024 * 1024;
const PART_RE = /^\.[0-9a-f]{24}\.mycast-part$/;
const transfers = new Map();     // id -> transfer
const transferByKey = new Map(); // "name|size|mtime" -> transfer (lets a re-picked file resume)

// ranges: sorted, merged list of [start, end) byte ranges already received.
function addRange(ranges, start, end) {
  const all = ranges.concat([[start, end]]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const r of all) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

// End of the received range that contains pos, or 0 if pos has not arrived yet.
function availableUntil(ranges, pos) {
  for (const r of ranges) if (r[0] <= pos && pos < r[1]) return r[1];
  return 0;
}

function firstMissing(ranges, from, size) {
  let p = from;
  for (const r of ranges) {
    if (r[1] <= p) continue;
    if (r[0] > p) break;
    p = r[1];
  }
  return p < size ? p : -1;
}

function receivedBytes(t) {
  return t.ranges.reduce((sum, r) => sum + (r[1] - r[0]), 0);
}

// Upload next whatever the TV will need soonest. A TV request that is waiting for missing
// bytes wins (the newest one, i.e. the latest seek); otherwise continue after the newest reader.
function nextOffset(t) {
  if (t.complete) return -1;
  let best = null;
  t.readerList.forEach((r) => {
    if (!best || (r.waiting && !best.waiting) || (r.waiting === best.waiting && r.seq > best.seq)) best = r;
  });
  const from = best ? best.pos : t.playhead;
  const p = firstMissing(t.ranges, from, t.size);
  return p >= 0 ? p : firstMissing(t.ranges, 0, t.size);
}

function transferInfo(t) {
  return {
    id: t.id,
    name: t.complete && t.finalPath ? path.basename(t.finalPath) : t.name,
    size: t.size,
    received: receivedBytes(t),
    complete: t.complete,
    next: nextOffset(t),
    url: '/transfer/' + t.id + '/' + encodeURIComponent(t.name),
  };
}

function registerTransfer(t) {
  transfers.set(t.id, t);
  transferByKey.set(t.key, t);
  return t;
}

function createTransfer(req, res, url) {
  const name = cleanFileName(url.searchParams.get('name'));
  const size = Number(url.searchParams.get('size'));
  const ext = extOf(name);
  if (!name || name === ext || !Number.isSafeInteger(size) || size <= 0) return sendError(res, 400, 'Bad name or size');
  if (!VIDEO_EXT.has(ext)) return sendError(res, 415, 'Only ' + Array.from(VIDEO_EXT).join(', ') + ' files');
  const key = name + '|' + size + '|' + (url.searchParams.get('mtime') || '');
  const dir = MEDIA_DIRS[0];

  // Same file picked again: resume the unfinished upload, or reuse the finished one.
  const existing = transferByKey.get(key);
  if (existing && (!existing.complete || fs.existsSync(existing.finalPath))) {
    return sendJson(res, 200, transferInfo(existing));
  }

  const base = { id: crypto.randomBytes(12).toString('hex'), key, name, size, type: MIME[ext] || 'video/mp4',
    playhead: 0, waiters: new Set(), readerList: new Set(), seq: 0 };

  // Already in the video folder (e.g. sent before a server restart): no upload needed.
  const already = path.join(dir, name);
  try {
    if (fs.statSync(already).size === size) {
      const t = registerTransfer(Object.assign(base, { complete: true, finalPath: already, fd: null, ranges: [[0, size]] }));
      return sendJson(res, 200, transferInfo(t));
    }
  } catch (e) { /* not there */ }

  const tmpPath = path.join(dir, '.' + base.id + '.mycast-part');
  let fd;
  try {
    fd = fs.openSync(tmpPath, 'w+');
    fs.ftruncateSync(fd, size);
  } catch (e) {
    if (fd !== undefined) fs.closeSync(fd);
    fs.unlink(tmpPath, () => {});
    return sendError(res, 507, 'Cannot create the file (disk full?)');
  }
  const t = registerTransfer(Object.assign(base, { complete: false, tmpPath, finalPath: null, fd, ranges: [] }));
  console.log('[send] + ' + name + ' (' + Math.round(size / 1048576) + ' MB)');
  sendJson(res, 201, transferInfo(t));
}

function finishTransfer(t) {
  t.complete = true;
  try {
    t.finalPath = uniquePath(MEDIA_DIRS[0], t.name);
    fs.renameSync(t.tmpPath, t.finalPath); // open file handles stay valid after a rename
  } catch (e) {
    console.error('[send] could not rename ' + t.tmpPath + ': ' + e.message);
    t.finalPath = t.tmpPath;
  }
  console.log('[send] done ' + t.finalPath);
  closeIfIdle(t);
}

function closeIfIdle(t) {
  if (t.complete && t.readerList.size === 0 && t.fd !== null) {
    fs.close(t.fd, () => {});
    t.fd = null;
  }
}

function receiveChunk(req, res, id, url) {
  const t = transfers.get(id);
  if (!t) { req.resume(); return sendError(res, 404, 'Unknown transfer (server restarted?)'); }
  if (t.complete) { req.resume(); return sendJson(res, 200, transferInfo(t)); }
  const offset = Number(url.searchParams.get('offset'));
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= t.size) { req.resume(); return sendError(res, 400, 'Bad offset'); }

  const chunks = [];
  let length = 0;
  let tooBig = false;
  req.on('data', (c) => {
    length += c.length;
    if (length > TRANSFER_CHUNK_MAX) { tooBig = true; return; }
    chunks.push(c);
  });
  req.on('error', () => {});
  req.on('end', () => {
    if (tooBig) return sendError(res, 413, 'Chunk too big');
    if (!length || offset + length > t.size) return sendError(res, 400, 'Bad chunk');
    const buf = Buffer.concat(chunks, length);
    fs.write(t.fd, buf, 0, length, offset, (err) => {
      if (err) return sendError(res, 500, 'Write failed');
      if (t.complete) return sendJson(res, 200, transferInfo(t));
      t.ranges = addRange(t.ranges, offset, offset + length);
      if (receivedBytes(t) >= t.size) finishTransfer(t);
      Array.from(t.waiters).forEach((wake) => wake()); // TV readers waiting for these bytes
      sendJson(res, 200, transferInfo(t));
    });
  });
  // An aborted request (phone locked mid-chunk) never reaches 'end', so nothing is written.
}

function serveTransfer(req, res, rest) {
  const t = transfers.get(rest.split('/')[0]);
  if (!t) return sendError(res, 404, 'Not found');
  if (t.complete && t.fd === null) return sendFile(req, res, t.finalPath);
  const range = writeRangeHead(req, res, t.size, t.type);
  if (!range) return;

  const reader = { pos: range.start, waiting: false, seq: ++t.seq };
  t.readerList.add(reader);
  let pos = range.start;
  let closed = false;
  let waiter = null;

  function done(ok) {
    if (closed) return;
    closed = true;
    if (waiter) t.waiters.delete(waiter);
    t.readerList.delete(reader);
    closeIfIdle(t);
    if (ok) res.end(); else res.destroy();
  }

  function step() {
    if (closed) return;
    if (pos > range.end) return done(true);
    t.playhead = reader.pos = pos;
    const until = availableUntil(t.ranges, pos);
    if (!until) {
      // Not uploaded yet: wait (as long as it takes) until the phone sends it.
      reader.waiting = true;
      waiter = () => { t.waiters.delete(waiter); waiter = null; reader.waiting = false; step(); };
      t.waiters.add(waiter);
      return;
    }
    const n = Math.min(until, range.end + 1, pos + READ_CHUNK) - pos;
    const buf = Buffer.allocUnsafe(n);
    fs.read(t.fd, buf, 0, n, pos, (err, bytes) => {
      if (closed) return;
      if (err || !bytes) return done(false);
      pos += bytes;
      if (res.write(bytes === n ? buf : buf.subarray(0, bytes))) step();
      else res.once('drain', step); // TV buffer full: continue when it wants more
    });
  }

  res.on('close', () => done(false));
  step();
}

// Delete a video from the upload folder (the first video folder) only.
function deleteMedia(req, res, url) {
  const file = String(url.searchParams.get('file') || '');
  const m = /^\/media\/0\/(.+)$/.exec(file);
  let full = null;
  try { full = m ? safeJoin(MEDIA_DIRS[0], decodeURIComponent(m[1])) : null; } catch (e) { full = null; }
  if (!full || !VIDEO_EXT.has(extOf(full))) return sendError(res, 403, 'Only videos in the upload folder can be deleted');
  fs.unlink(full, (err) => {
    if (err) return sendError(res, 404, 'Not found');
    transferByKey.forEach((t, key) => {
      if (t.finalPath === full) { transferByKey.delete(key); transfers.delete(t.id); }
    });
    console.log('[media] deleted ' + full);
    res.writeHead(204);
    res.end();
  });
}

// Leftover partial files from a previous run cannot be resumed (state lived in memory).
function cleanupPartials() {
  try {
    fs.readdirSync(MEDIA_DIRS[0]).forEach((n) => {
      if (PART_RE.test(n) || /^\.upload-.*\.part$/.test(n)) fs.unlink(path.join(MEDIA_DIRS[0], n), () => {});
    });
  } catch (e) { /* folder missing */ }
}

// ---------- HTTP routing ----------

const server = http.createServer((req, res) => {
  let url;
  let pathname;
  try {
    url = new URL(req.url, 'http://localhost');
    pathname = decodeURIComponent(url.pathname);
  } catch (e) {
    return sendError(res, 400, 'Bad request');
  }
  if (pathname.indexOf('\0') !== -1) return sendError(res, 400, 'Bad request');

  if (pathname === '/api/upload') return upload(req, res, url);
  if (pathname === '/api/transfer' && req.method === 'POST') return createTransfer(req, res, url);
  if (pathname.startsWith('/api/transfer/') && req.method === 'PUT') return receiveChunk(req, res, pathname.slice(14), url);
  if (pathname === '/api/media' && req.method === 'DELETE') return deleteMedia(req, res, url);

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }
  if (pathname === '/api/media') {
    return listMedia(req, res).catch(() => sendError(res, 500, 'Could not list media'));
  }
  // The TV page asks for this when it is opened as http://localhost:3000/tv, because a
  // phone cannot open "localhost": the QR code must carry this computer's Wi-Fi address.
  if (pathname === '/api/info') {
    return sendJson(res, 200, { lan: lanAddresses().map((ip) => 'http://' + ip + ':' + PORT + '/') });
  }
  if (pathname === '/api/transfers') {
    const items = [];
    transfers.forEach((t) => {
      if (!t.complete) items.push({ id: t.id, name: t.name, size: t.size, received: receivedBytes(t) });
    });
    return sendJson(res, 200, { items });
  }
  if (pathname.startsWith('/media/')) return serveMedia(req, res, pathname.slice(7));
  if (pathname.startsWith('/subs/')) return serveSubs(req, res, pathname.slice(6));
  if (pathname.startsWith('/transfer/')) return serveTransfer(req, res, pathname.slice(10));
  if (CLASSIC_ROUTES[pathname]) return sendFile(req, res, path.join(CLASSIC_DIR, CLASSIC_ROUTES[pathname]));
  serveStatic(req, res, pathname);
});

// Large uploads can take minutes on Wi-Fi; do not time them out.
server.requestTimeout = 0;

// ---------- WebSocket relay ----------

// 2 MB: room for subtitle text sent along with a load message.
const wss = new WebSocketServer({ server, maxPayload: 2 * 1024 * 1024 });

function countRoles() {
  const counts = { tv: 0, phone: 0 };
  wss.clients.forEach((c) => {
    if (c.readyState === WebSocket.OPEN && counts[c.role] !== undefined) counts[c.role]++;
  });
  return counts;
}

// Server-originated presence info so each side can show whether the other is online.
function broadcastPeers() {
  const counts = countRoles();
  const text = JSON.stringify({ type: 'peers', tv: counts.tv, phone: counts.phone });
  wss.clients.forEach((c) => {
    if (c.readyState === WebSocket.OPEN && c.role) c.send(text);
  });
}

wss.on('connection', (ws, req) => {
  const role = new URL(req.url, 'http://localhost').searchParams.get('role');
  if (role !== 'tv' && role !== 'phone') {
    ws.close(1008, 'role must be tv or phone');
    return;
  }
  ws.role = role;
  ws.isAlive = true;
  const target = role === 'tv' ? 'phone' : 'tv';
  const who = role + '@' + req.socket.remoteAddress;
  console.log('[ws] + ' + who);

  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    const text = data.toString();
    let msg;
    try { msg = JSON.parse(text); } catch (e) { return; }
    if (!msg || typeof msg.type !== 'string') return;

    // Forward only to clients of the other role; never back to the sender.
    wss.clients.forEach((c) => {
      if (c !== ws && c.role === target && c.readyState === WebSocket.OPEN) c.send(text);
    });
    if (msg.type !== 'status') console.log('[ws] ' + role + ' -> ' + target + ': ' + msg.type);
  });

  ws.on('close', () => {
    console.log('[ws] - ' + who);
    broadcastPeers();
  });
  ws.on('error', () => {});

  broadcastPeers();
});

// Drop dead connections (e.g. phone went to sleep without closing the socket).
const heartbeat = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);
wss.on('close', () => clearInterval(heartbeat));

// ---------- Startup ----------

function lanAddresses() {
  const result = [];
  const ifaces = os.networkInterfaces();
  Object.keys(ifaces).forEach((name) => {
    (ifaces[name] || []).forEach((a) => {
      const isV4 = a.family === 'IPv4' || a.family === 4;
      if (isV4 && !a.internal) result.push(a.address);
    });
  });
  // Prefer typical home-network ranges first.
  const rank = (ip) => (/^192\.168\./.test(ip) ? 0 : /^10\./.test(ip) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  return result.sort((a, b) => rank(a) - rank(b));
}

try {
  fs.mkdirSync(MEDIA_DIRS[0], { recursive: true });
} catch (e) {
  console.error('Cannot create media folder ' + MEDIA_DIRS[0] + ': ' + e.message);
}
cleanupPartials();

// On a Mac, stop the computer from sleeping while MyCast runs (screen lock is fine;
// sleep would stop the server). caffeinate exits by itself when this process exits.
// Set KEEP_AWAKE=0 to turn this off.
let keepAwake = false;
if (process.platform === 'darwin' && process.env.KEEP_AWAKE !== '0') {
  try {
    const c = spawn('caffeinate', ['-i', '-s', '-w', String(process.pid)], { stdio: 'ignore' });
    c.on('error', () => {});
    c.unref();
    keepAwake = true;
  } catch (e) { /* not available */ }
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error('Port ' + PORT + ' is already in use. Is MyCast already running?');
  } else {
    console.error(err);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const ips = lanAddresses();
  const main = ips[0] || 'localhost';
  console.log('MyCast listening on ' + HOST + ':' + PORT);
  console.log('');
  console.log('  Phone (remote):  http://' + main + ':' + PORT + '/');
  console.log('  TV (receiver):   http://' + main + ':' + PORT + '/tv');
  if (ips.length > 1) console.log('\n  Other addresses: ' + ips.slice(1).join(', '));
  if (!ips.length) console.log('\n  No LAN IPv4 address found. Are you connected to Wi-Fi?');
  console.log('');
  console.log('  Video folders:   ' + MEDIA_DIRS.join('\n                   '));
  if (keepAwake) console.log('\n  Keeping this Mac awake while MyCast runs. Locking the screen is fine; closing the lid on battery still sleeps.');
  console.log('');
});
