'use strict';

// End-to-end check: starts the server on a spare port, checks the pages over HTTP,
// and checks that WebSocket messages only reach clients with the other role.
// Run with: npm test

const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const WebSocket = require('ws');

// Throwaway media folder with known files.
const MEDIA = fs.mkdtempSync(path.join(os.tmpdir(), 'mycast-test-'));
const VIDEO_BYTES = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
fs.writeFileSync(path.join(MEDIA, 'Movie One.mp4'), VIDEO_BYTES);
fs.writeFileSync(path.join(MEDIA, 'Movie One.si.srt'), '\uFEFF1\r\n00:00:01,000 --> 00:00:02,500\r\nආයුබෝවන්\r\n');
fs.writeFileSync(path.join(MEDIA, '.hidden.mp4'), 'x');
fs.writeFileSync(path.join(MEDIA, 'notes.txt'), 'x');
fs.mkdirSync(path.join(MEDIA, 'Shows'));
fs.writeFileSync(path.join(MEDIA, 'Shows', 'Clip.webm'), 'webm');

const PORT = 40000 + Math.floor(Math.random() * 10000);
const BASE = 'http://127.0.0.1:' + PORT;
const WS_BASE = 'ws://127.0.0.1:' + PORT;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;

function ok(name) {
  passed++;
  console.log('  ✓ ' + name);
}

function request(method, pathname, headers, body) {
  return new Promise((resolve, reject) => {
    // Raw path is sent as-is, so traversal attempts reach the server unmodified.
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode, buf, body: buf.toString(), type: res.headers['content-type'], headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

const get = (pathname, headers) => request('GET', pathname, headers);

// Opens a client and records every message except server presence updates.
function client(role) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_BASE + '/?role=' + role);
    ws.received = [];
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type !== 'peers') ws.received.push(msg);
    });
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

function startServer() {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: Object.assign({}, process.env, { PORT: String(PORT), MEDIA_DIR: MEDIA, KEEP_AWAKE: '0' }),
    });
    let out = '';
    const timer = setTimeout(() => reject(new Error('Server did not start:\n' + out)), 5000);
    proc.stdout.on('data', (c) => {
      out += c;
      if (/TV \(receiver\).*\n/.test(out)) { clearTimeout(timer); resolve({ proc, out }); }
    });
    proc.stderr.on('data', (c) => { out += c; });
    proc.on('exit', (code) => reject(new Error('Server exited (' + code + '):\n' + out)));
  });
}

async function main() {
  const { proc, out } = await startServer();
  try {
    console.log('Startup output:\n' + out.trim().split('\n').map((l) => '  | ' + l).join('\n') + '\n');
    assert.match(out, /Phone \(remote\):\s+http:\/\/\S+:\d+\//);
    assert.match(out, /TV \(receiver\):\s+http:\/\/\S+:\d+\/tv/);
    ok('prints phone and TV URLs');

    console.log('HTTP');
    let r = await get('/');
    assert.strictEqual(r.status, 200);
    assert.match(r.type, /text\/html/);
    assert.match(r.body, /Connect to your TV/);
    ok('GET / -> 200 phone remote (index.html)');

    r = await get('/tv');
    assert.strictEqual(r.status, 200);
    assert.match(r.body, /MyCast TV/);
    ok('GET /tv -> 200 tv.html');

    for (const p of ['/sw.js', '/config.js', '/js/signal.js', '/vendor/qrcode.js']) {
      r = await get(p);
      assert.strictEqual(r.status, 200, p);
      assert.match(r.type, /javascript/, p);
    }
    ok('service worker, config and scripts are served');

    r = await get('/api/info');
    assert.strictEqual(r.status, 200);
    assert.ok(Array.isArray(JSON.parse(r.body).lan));
    ok('GET /api/info lists the Wi-Fi addresses for the TV QR code');

    r = await get('/classic');
    assert.strictEqual(r.status, 200);
    assert.match(r.body, /Send a video from this phone/);
    r = await get('/classic/tv');
    assert.strictEqual(r.status, 200);
    ok('classic (server-based) version is still served under /classic');

    r = await get('/does-not-exist');
    assert.strictEqual(r.status, 404);
    ok('unknown path -> 404');

    for (const p of ['/../server.js', '/..%2fserver.js', '/%2e%2e/package.json', '/..%5cserver.js', '/%00']) {
      r = await get(p);
      assert.notStrictEqual(r.status, 200, p + ' should not be served');
      assert.ok(!/require\(|"dependencies"/.test(r.body), p + ' leaked a file');
    }
    ok('path traversal attempts are refused');

    console.log('Media library');
    r = await get('/api/media');
    assert.strictEqual(r.status, 200);
    let items = JSON.parse(r.body).items;
    assert.deepStrictEqual(items.map((i) => i.name).sort(), ['Clip.webm', 'Movie One.mp4']);
    ok('lists videos in subfolders, skips hidden and non-video files');

    const movie = items.find((i) => i.name === 'Movie One.mp4');
    assert.ok(movie.subtitle, 'subtitle should be paired');
    assert.strictEqual(items.find((i) => i.name === 'Clip.webm').folder, 'Shows');
    ok('pairs "Movie One.si.srt" with "Movie One.mp4"');

    r = await get(movie.url);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.type, 'video/mp4');
    assert.ok(r.buf.equals(VIDEO_BYTES));
    ok('serves the video file');

    r = await get(movie.url, { Range: 'bytes=100-199' });
    assert.strictEqual(r.status, 206);
    assert.strictEqual(r.headers['content-range'], 'bytes 100-199/1000');
    assert.ok(r.buf.equals(VIDEO_BYTES.slice(100, 200)));
    r = await get(movie.url, { Range: 'bytes=990-' });
    assert.ok(r.buf.equals(VIDEO_BYTES.slice(990)));
    r = await get(movie.url, { Range: 'bytes=5000-' });
    assert.strictEqual(r.status, 416);
    ok('supports Range requests (seeking)');

    r = await get(movie.subtitle);
    assert.strictEqual(r.status, 200);
    assert.match(r.type, /text\/vtt/);
    assert.match(r.body, /^WEBVTT\n\n1\n00:00:01\.000 --> 00:00:02\.500\nආයුබෝවන්/);
    ok('converts .srt to WebVTT (Sinhala text intact)');

    for (const p of ['/media/0/..%2f..%2fpackage.json', '/media/0/.hidden.mp4', '/media/0/notes.txt', '/media/9/Movie%20One.mp4', '/subs/0/..%2fserver.js']) {
      r = await get(p);
      assert.strictEqual(r.status, 404, p);
    }
    ok('media paths cannot escape the folder or reach hidden/other files');

    r = await request('POST', '/api/upload?name=' + encodeURIComponent('../../Up load.mp4'), {}, Buffer.from('uploaded'));
    assert.strictEqual(r.status, 201);
    assert.strictEqual(JSON.parse(r.body).name, 'Up load.mp4');
    assert.strictEqual(fs.readFileSync(path.join(MEDIA, 'Up load.mp4'), 'utf8'), 'uploaded');
    r = await request('POST', '/api/upload?name=Up%20load.mp4', {}, Buffer.from('again'));
    assert.strictEqual(JSON.parse(r.body).name, 'Up load (1).mp4');
    ok('upload saves into the media folder, strips paths, never overwrites');

    r = await request('POST', '/api/upload?name=evil.sh', {}, Buffer.from('rm -rf'));
    assert.strictEqual(r.status, 415);
    assert.ok(!fs.existsSync(path.join(MEDIA, 'evil.sh')));
    assert.ok(!fs.readdirSync(MEDIA).some((n) => n.endsWith('.part')));
    ok('upload rejects non-video files and leaves no temp files');

    r = await get('/api/media');
    items = JSON.parse(r.body).items;
    assert.strictEqual(items.length, 4);
    ok('uploaded videos appear in the list');

    console.log('Send from phone (plays while sending, resumable)');
    const FILE = Buffer.alloc(1500 * 1024);
    for (let i = 0; i < FILE.length; i++) FILE[i] = (i * 7) % 251;
    const K = 1024;
    const put = (id, offset, start, end) =>
      request('PUT', '/api/transfer/' + id + '?offset=' + offset, {}, FILE.subarray(start, end)).then((x) => {
        assert.strictEqual(x.status, 200, x.body);
        return JSON.parse(x.body);
      });

    r = await request('POST', '/api/transfer?name=' + encodeURIComponent('Big Film.mp4') + '&size=' + FILE.length + '&mtime=123');
    assert.strictEqual(r.status, 201);
    let info = JSON.parse(r.body);
    assert.strictEqual(info.next, 0);
    assert.strictEqual(info.complete, false);
    ok('phone starts a transfer');

    // The TV starts playing immediately, before anything is uploaded.
    const fullPlay = get(info.url);
    await wait(100);

    info = await put(info.id, 0, 0, 600 * K);
    assert.strictEqual(info.next, 600 * K);
    assert.strictEqual(info.received, 600 * K);
    ok('chunks are stored and the next offset continues where the TV is');

    // TV seeks ahead to a part that has not arrived yet: that part is uploaded next.
    const seekPlay = get(info.url, { Range: 'bytes=1000000-1000099' });
    await wait(150);
    info = await put(info.id, 600 * K, 600 * K, 700 * K);
    assert.strictEqual(info.next, 1000000);
    ok('a TV seek to missing data makes that data upload first');

    info = await put(info.id, 1000000, 1000000, 1100000);
    r = await seekPlay;
    assert.strictEqual(r.status, 206);
    assert.ok(r.buf.equals(FILE.subarray(1000000, 1000100)));
    ok('the seek is served as soon as its bytes arrive');

    // A chunk aborted halfway (phone locked) must not be stored.
    await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: PORT, method: 'PUT', path: '/api/transfer/' + info.id + '?offset=' + 700 * K,
        headers: { 'Content-Length': 100 * K } });
      req.on('error', () => resolve());
      req.write(FILE.subarray(700 * K, 750 * K));
      setTimeout(() => { req.destroy(); resolve(); }, 100);
    });
    await wait(100);
    r = await request('POST', '/api/transfer?name=' + encodeURIComponent('Big Film.mp4') + '&size=' + FILE.length + '&mtime=123');
    const resumed = JSON.parse(r.body);
    assert.strictEqual(resumed.id, info.id);
    assert.strictEqual(resumed.received, 700 * K + 100000);
    ok('after an interrupted chunk, picking the same file resumes the same transfer');

    let pending = JSON.parse((await get('/api/transfers')).body).items;
    assert.deepStrictEqual(pending.map((t) => [t.id, t.name, t.received]), [[info.id, 'Big Film.mp4', 700 * K + 100000]]);
    ok('unfinished sends are listed (so a refreshed phone can offer to continue)');

    // Finish by following the server's "next" hints, like the phone does.
    let guard = 0;
    info = resumed;
    while (!info.complete && guard++ < 50) {
      info = await put(info.id, info.next, info.next, Math.min(FILE.length, info.next + 256 * K));
    }
    assert.ok(info.complete);
    r = await fullPlay;
    assert.strictEqual(r.status, 200);
    assert.ok(r.buf.equals(FILE));
    ok('the TV plays the whole video, which completes as it uploads');

    pending = JSON.parse((await get('/api/transfers')).body).items;
    assert.deepStrictEqual(pending, []);
    ok('finished sends leave the unfinished list');

    assert.ok(fs.existsSync(path.join(MEDIA, 'Big Film.mp4')));
    assert.ok(!fs.readdirSync(MEDIA).some((n) => n.endsWith('.mycast-part')));
    r = await get(info.url, { Range: 'bytes=0-9' });
    assert.ok(r.buf.equals(FILE.subarray(0, 10)));
    items = JSON.parse((await get('/api/media')).body).items;
    const film = items.find((i) => i.name === 'Big Film.mp4');
    assert.ok(film && film.deletable);
    ok('the finished video is saved and appears in My videos');

    r = await request('POST', '/api/transfer?name=' + encodeURIComponent('Big Film.mp4') + '&size=' + FILE.length + '&mtime=123');
    assert.strictEqual(JSON.parse(r.body).complete, true);
    ok('sending the same video again needs no upload');

    r = await request('PUT', '/api/transfer/doesnotexist?offset=0', {}, Buffer.from('x'));
    assert.strictEqual(r.status, 404);
    r = await request('POST', '/api/transfer?name=x.exe&size=10');
    assert.strictEqual(r.status, 415);
    ok('bad transfers are rejected');

    r = await request('DELETE', '/api/media?file=' + encodeURIComponent('/media/0/..%2F..%2Fpackage.json'));
    assert.strictEqual(r.status, 403);
    r = await request('DELETE', '/api/media?file=' + encodeURIComponent(film.url));
    assert.strictEqual(r.status, 204);
    assert.ok(!fs.existsSync(path.join(MEDIA, 'Big Film.mp4')));
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'package.json')));
    ok('delete removes only videos in the upload folder');

    console.log('WebSocket relay');
    const tv = await client('tv');
    const phone1 = await client('phone');
    const phone2 = await client('phone');
    await wait(150);

    const load = { type: 'load', url: 'https://example.com/video.mp4' };
    phone1.send(JSON.stringify(load));
    await wait(200);
    assert.deepStrictEqual(tv.received, [load]);
    ok('phone -> tv: TV receives the message');
    assert.deepStrictEqual(phone1.received, []);
    ok('phone -> tv: not echoed to the sender');
    assert.deepStrictEqual(phone2.received, []);
    ok('phone -> tv: other phones do not receive it');

    const status = { type: 'status', state: 'playing', time: 1, duration: 10 };
    tv.send(JSON.stringify(status));
    await wait(200);
    assert.deepStrictEqual(phone1.received, [status]);
    assert.deepStrictEqual(phone2.received, [status]);
    assert.deepStrictEqual(tv.received, [load]);
    ok('tv -> phone: all phones receive it, TV does not');

    tv.received.length = 0;
    phone1.send('not json');
    phone1.send(JSON.stringify({ noType: true }));
    await wait(200);
    assert.deepStrictEqual(tv.received, []);
    ok('invalid messages are dropped');

    const peers = await new Promise((resolve) => {
      const ws = new WebSocket(WS_BASE + '/?role=phone');
      ws.on('message', (d) => {
        const m = JSON.parse(d.toString());
        if (m.type === 'peers') { ws.close(); resolve(m); }
      });
    });
    assert.strictEqual(peers.tv, 1);
    ok('server reports connected TV count');

    const closeCode = await new Promise((resolve) => {
      const ws = new WebSocket(WS_BASE + '/?role=hacker');
      ws.on('close', (code) => resolve(code));
      ws.on('error', () => {});
    });
    assert.strictEqual(closeCode, 1008);
    ok('unknown role is rejected');

    [tv, phone1, phone2].forEach((ws) => ws.close());
    console.log('\nAll ' + passed + ' checks passed.');
  } finally {
    proc.removeAllListeners('exit');
    proc.kill();
    fs.rmSync(MEDIA, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nFAILED: ' + (err && err.stack || err));
  process.exit(1);
});
