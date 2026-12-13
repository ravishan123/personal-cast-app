'use strict';

// Real-browser end-to-end test.
// Opens a "TV" window and a "phone" window (separate browser profiles, like two devices),
// pairs them through the local server, then sends videos over WebRTC and checks playback,
// the remote, the QR link, refresh/reload recovery, automatic storage cleanup and delete.
//
// Needs Chrome, Chromium, Edge or Brave installed. Run with: npm run test:e2e
// (set CHROME_PATH=/path/to/browser if it is not found automatically).
// MYCAST_SIGNAL=peerjs npm run test:e2e pairs through the public PeerJS server instead of
// the local server (what a Netlify-hosted copy does).

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

let puppeteer;
try {
  puppeteer = require('puppeteer-core');
} catch (e) {
  console.error('puppeteer-core is not installed. Run: npm install');
  process.exit(1);
}

const ROOT = path.join(__dirname, '..');
const PORT = 41000 + Math.floor(Math.random() * 5000);
const BASE = 'http://localhost:' + PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mycast-e2e-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let step = 0;
const ok = (m) => console.log('  ✓ ' + (++step) + '. ' + m);

function findBrowser() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge', '/usr/bin/brave-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  return candidates.find((p) => fs.existsSync(p));
}

async function until(fn, ms, what) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e.message; }
    await wait(200);
  }
  throw new Error('Timed out waiting for: ' + what + ' (last: ' + JSON.stringify(last) + ')');
}

function startServer() {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
      env: Object.assign({}, process.env, { PORT: String(PORT), MEDIA_DIR: path.join(TMP, 'media'), KEEP_AWAKE: '0' }),
    });
    let out = '';
    proc.stdout.on('data', (c) => { out += c; if (/TV \(receiver\).*\n/.test(out)) resolve(proc); });
    proc.stderr.on('data', (c) => { out += c; });
    setTimeout(() => reject(new Error('server start timeout\n' + out)), 5000);
  });
}

// Records a canvas animation to WebM with MediaRecorder, so no video files or ffmpeg are needed.
async function makeVideo(page, seconds) {
  const b64 = await page.evaluate(async (seconds) => {
    const c = document.createElement('canvas');
    c.width = 640; c.height = 360;
    const g = c.getContext('2d');
    const rec = new MediaRecorder(c.captureStream(30), { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 1500000 });
    const parts = [];
    rec.ondataavailable = (e) => parts.push(e.data);
    let n = 0;
    const timer = setInterval(() => {
      n++;
      g.fillStyle = 'hsl(' + (n * 7 % 360) + ',70%,50%)';
      g.fillRect(0, 0, 640, 360);
      for (let i = 0; i < 150; i++) { g.fillStyle = 'rgb(' + (Math.random() * 255 | 0) + ',0,0)'; g.fillRect(Math.random() * 640, Math.random() * 360, 20, 20); }
      g.fillStyle = '#fff'; g.font = '80px sans-serif'; g.fillText(String(n), 250, 200);
    }, 33);
    rec.start(500);
    await new Promise((r) => setTimeout(r, seconds * 1000));
    rec.stop();
    await new Promise((r) => { rec.onstop = r; });
    clearInterval(timer);
    const buf = new Uint8Array(await new Blob(parts, { type: 'video/webm' }).arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(s);
  }, seconds);
  return Buffer.from(b64, 'base64');
}

(async () => {
  const executablePath = findBrowser();
  if (!executablePath) {
    console.error('No Chrome/Chromium/Edge/Brave found. Set CHROME_PATH=/path/to/browser');
    process.exit(1);
  }
  console.log('Browser: ' + executablePath);
  const server = await startServer();
  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--no-first-run', '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  });
  const logs = [];
  const SIGNAL = process.env.MYCAST_SIGNAL;
  if (SIGNAL) console.log('Pairing: ' + SIGNAL);
  const watch = async (name, p) => {
    if (SIGNAL) {
      await p.setRequestInterception(true);
      p.on('request', (r) => {
        if (new URL(r.url()).pathname === '/config.js') {
          r.respond({ contentType: 'text/javascript', body: 'window.MYCAST_CONFIG = { signal: ' + JSON.stringify(SIGNAL) + ' };' });
        } else r.continue();
      });
    }
    p.on('console', (m) => logs.push(name + ' console.' + m.type() + ': ' + m.text()));
    p.on('pageerror', (e) => logs.push(name + ' PAGE ERROR: ' + e.message));
    p.on('dialog', (d) => d.accept());
  };
  try {
    const tvCtx = await browser.createBrowserContext();
    const phoneCtx = await browser.createBrowserContext();
    const tv = await tvCtx.newPage();
    const phone = await phoneCtx.newPage();
    await tv.setViewport({ width: 1280, height: 720 });
    await phone.setViewport({ width: 390, height: 844 });
    await watch('tv', tv);
    await watch('phone', phone);

    const splash = async (name, p) => {
      assert.ok(await p.$eval('#splash svg', (e) => e.getBoundingClientRect().width > 150), name + ' splash is large');
      await until(() => p.evaluate(() => !document.getElementById('splash')), 6000, name + ' splash ends');
      ok('the ' + name + ' page opens with the animated logo, then shows the app');
    };
    await phone.goto(BASE + '/');
    await splash('phone', phone);
    const vid = await makeVideo(phone, 30);
    const file = (n) => path.join(TMP, 'Film ' + n + '.webm');
    ['A', 'B', 'C'].forEach((n) => fs.writeFileSync(file(n), vid));
    fs.writeFileSync(path.join(TMP, 'Film A.srt'), '1\n00:00:00,500 --> 00:00:05,000\nආයුබෝවන් subtitle\n');
    console.log('Test video: ' + Math.round(vid.length / 1024) + ' KB\n');

    // Lets the test pretend the TV's storage is nearly full.
    await tv.evaluateOnNewDocument(() => {
      const real = navigator.storage.estimate.bind(navigator.storage);
      navigator.storage.estimate = () => real().then((e) => ({ usage: e.usage, quota: window.__quota || e.quota }));
    });

    await tv.goto(BASE + '/tv');
    await splash('TV', tv);
    const code = await until(() => tv.$eval('#code', (e) => /^\d{3} \d{3}$/.test(e.textContent) && e.textContent.replace(' ', '')), 8000, 'TV code');
    ok('TV shows pairing code ' + code);
    assert.ok(await tv.$eval('#qr', (e) => !!e.querySelector('svg path, svg rect')));
    ok('TV shows a QR code');
    await until(() => tv.evaluate(() => navigator.serviceWorker.controller !== null), 10000, 'service worker');
    ok('service worker is active on the TV');

    const shows = (p, name, ms) => until(() => p.evaluate((n) => Array.from(document.querySelectorAll('[data-screen]'))
      .filter((s) => !s.hidden).map((s) => s.getAttribute('data-screen')).join() === n, name), ms || 5000, 'phone screen ' + name);
    await shows(phone, 'choose');
    assert.ok(await phone.$eval('a.pick', (a) => /\/tv$/.test(a.href)), 'TV card opens /tv');
    await phone.click('#choose-phone');
    await shows(phone, 'home');
    ok('first visit: the phone asks TV or phone, then offers to connect');

    // Scan the TV's real QR code with a fake camera. Deleting BarcodeDetector tests the iPhone path (jsQR).
    const qrSvg = await tv.$eval('#qr', (e) => e.innerHTML);
    await phone.evaluate((svg) => {
      delete window.BarcodeDetector;
      window.__stopped = 0;
      navigator.mediaDevices.getUserMedia = async () => {
        const c = document.createElement('canvas'); c.width = 640; c.height = 480;
        const g = c.getContext('2d');
        const img = new Image();
        img.src = 'data:image/svg+xml,' + encodeURIComponent(svg.replace('<svg ', '<svg width="300" height="300" '));
        await img.decode();
        setInterval(() => { g.fillStyle = '#fff'; g.fillRect(0, 0, 640, 480); g.drawImage(img, 170, 90, 300, 300); }, 50);
        const stream = c.captureStream(20);
        stream.getTracks().forEach((t) => { const stop = t.stop.bind(t); t.stop = () => { window.__stopped++; stop(); }; });
        return stream;
      };
    }, qrSvg);
    await phone.click('[data-screen=home] [data-go=scan]');
    await until(() => phone.$eval('#status', (e) => /ok|live/.test(e.className)), 25000, 'scan connects');
    await shows(phone, 'connected');
    assert.strictEqual(await phone.evaluate(() => window.__stopped), 1, 'camera is switched off');
    ok('scanning the TV\'s QR code in the app connects, and the camera turns off');
    await phone.click('#change-code');
    await shows(phone, 'home');
    await phone.click('[data-screen=home] [data-go=code]');
    await shows(phone, 'code');

    await phone.type('#code input', code); // connects as soon as 6 digits are typed
    await until(() => phone.$eval('#status', (e) => /ok|live/.test(e.className)), 15000, 'phone connects');
    await until(() => tv.$eval('#idle-title', (e) => e.textContent === 'Phone connected'), 5000, 'TV sees phone');
    ok('phone and TV connected directly (WebRTC)');

    await phone.type('#url', BASE + '/cast/v/nothing');
    await phone.click('#cast');
    await until(() => tv.evaluate(() => document.getElementById('video').src.indexOf('/cast/v/nothing') !== -1), 5000, 'TV loads link');
    ok('a link cast from the phone reaches the TV');
    await until(() => phone.$eval('#cast-error', (e) => !e.hidden && /Cannot play/.test(e.textContent)), 15000, 'error on phone');
    await shows(phone, 'connected');
    ok('a video the TV cannot play shows the reason on the phone');
    await until(() => tv.$eval('#idle', (e) => e.style.display !== 'none'), 5000, 'idle screen');

    await (await phone.$('#send-file')).uploadFile(file('A'), path.join(TMP, 'Film A.srt'));
    await until(() => tv.evaluate(() => { const v = document.getElementById('video'); return v.currentTime > 1 && !v.paused; }), 20000, 'TV plays');
    ok('the TV plays the video sent from the phone');
    await until(() => phone.$eval('#sends', (e) => /✓ 100%/.test(e.textContent)), 20000, 'send complete');
    ok('the phone shows the send reached 100%');
    assert.strictEqual(await tv.evaluate(() => { const t = document.querySelector('#video track'); return t && t.track && t.track.mode; }), 'showing');
    ok('subtitles are showing on the TV');

    await phone.click('#toggle');
    await until(() => tv.evaluate(() => document.getElementById('video').paused), 5000, 'pause');
    await phone.click('#toggle');
    await until(() => tv.evaluate(() => !document.getElementById('video').paused), 5000, 'play');
    ok('play/pause from the phone works');
    await until(() => phone.$eval('#now-title', (e) => e.textContent === 'Film A'), 5000, 'now playing');
    ok('the phone shows what is playing');
    await shows(phone, 'remote');
    await until(() => phone.$eval('#thumb', (e) => !!e.querySelector('img')), 5000, 'thumbnail');
    ok('the phone shows the remote with a picture of the video');
    await phone.click('#back');
    await shows(phone, 'connected');
    await phone.click('#now-bar');
    await shows(phone, 'remote');
    ok('Back opens the video list and the "Now on the TV" bar returns to the remote');

    // Recorded WebM files have no duration until the browser has looked for the end.
    await tv.evaluate(() => new Promise((r) => {
      const v = document.getElementById('video');
      if (isFinite(v.duration)) return r();
      v.addEventListener('durationchange', function f() { if (isFinite(v.duration)) { v.removeEventListener('durationchange', f); r(); } });
      v.currentTime = 1e9;
    }));
    await until(() => phone.$eval('#scrub', (e) => !e.disabled && Number(e.max) > 10), 5000, 'seek bar enabled');
    const bar = await (await phone.$('#scrub')).boundingBox();
    await phone.mouse.move(bar.x + bar.width * 0.8, bar.y + bar.height / 2);
    await phone.mouse.down();
    await phone.mouse.move(bar.x + bar.width * 0.2, bar.y + bar.height / 2, { steps: 5 });
    await phone.mouse.up();
    await until(() => tv.evaluate(() => { const v = document.getElementById('video'); return v.currentTime > 3 && v.currentTime < 10; }), 5000, 'seek from the phone');
    await tv.evaluate(() => document.getElementById('video').play());
    ok('dragging the seek bar on the phone moves the TV video');

    // TV player controls, like YouTube.
    await tv.mouse.move(640, 360);
    await tv.mouse.move(650, 370);
    await until(() => tv.$eval('#chrome', (e) => e.classList.contains('show')), 2000, 'controls appear');
    ok('moving the mouse on the TV shows the controls');
    await tv.click('#c-play');
    await until(() => tv.evaluate(() => document.getElementById('video').paused), 3000, 'TV pause button');
    await tv.click('#c-play');
    await until(() => tv.evaluate(() => !document.getElementById('video').paused), 3000, 'TV play button');
    ok('the TV play/pause button works');
    await tv.mouse.move(640, 300); // over the picture, away from the control bars
    await until(() => tv.evaluate(() => document.body.classList.contains('hide-cursor') && !document.getElementById('chrome').classList.contains('show')), 6000, 'controls and cursor hide');
    ok('controls and cursor hide again while playing');

    await phone.reload();
    await until(() => phone.$eval('#status', (e) => /ok|live/.test(e.className)), 15000, 'reconnect');
    assert.ok(await tv.evaluate(() => !document.getElementById('video').paused));
    await until(() => phone.$eval('#library', (e) => /Film A/.test(e.textContent)), 5000, 'library');
    ok('after a phone refresh the TV keeps playing and the phone reconnects');

    await phone.close();
    await tv.evaluate(() => { const v = document.getElementById('video'); const src = v.src; v.src = ''; v.src = src; return v.play().catch((e) => e.message); });
    await wait(500);
    const t0 = await tv.evaluate(() => document.getElementById('video').currentTime);
    await wait(2000);
    const t1 = await tv.evaluate(() => document.getElementById('video').currentTime);
    assert.ok(t1 > t0 + 1, 'video should advance without the phone: ' + t0 + ' -> ' + t1);
    ok('with the phone gone, the TV plays the video from its own storage');

    await tv.reload();
    await until(() => tv.evaluate(() => navigator.serviceWorker.controller !== null), 10000, 'sw after reload');
    const phone2 = await phoneCtx.newPage();
    await phone2.setViewport({ width: 390, height: 844 });
    await watch('phone2', phone2);
    await phoneCtx.overridePermissions(BASE, []);
    await phone2.evaluateOnNewDocument(() => localStorage.removeItem('mycast.phone.room'));
    await phone2.goto(BASE + '/?code=' + code); // what scanning the TV's QR code opens
    await until(() => phone2.$eval('#status', (e) => /ok|live/.test(e.className)), 15000, 'QR link connects');
    ok('opening the QR code link connects the phone without typing');
    await until(() => phone2.evaluate(() => !document.getElementById('splash')), 6000, 'splash ends'); // a tap would only skip it
    await until(() => phone2.$eval('#library', (e) => /Film A/.test(e.textContent)), 5000, 'library after TV reload');
    await phone2.evaluate(() => document.querySelector('#library li .row-btn').click());
    await until(() => tv.evaluate(() => document.getElementById('video').currentTime > 1), 10000, 'replay');
    ok('after a TV reload the saved video is still there and plays');

    await (await phone2.$('#send-file')).uploadFile(file('B'));
    await until(() => phone2.$eval('#library', (e) => /Film B/.test(e.textContent) && !/received/.test(e.textContent)), 20000, 'B complete');
    await shows(phone2, 'remote');
    await phone2.click('#stop-btn');
    await until(() => tv.$eval('#idle', (e) => e.style.display !== 'none'), 5000, 'idle screen');
    await shows(phone2, 'connected');
    ok('Stop casting returns the TV and the phone to their connected screens');
    await wait(500);
    const est = await tv.evaluate(() => navigator.storage.estimate());
    await tv.evaluate((q) => { window.__quota = q; }, est.usage + 150 * 1024 * 1024 + Math.floor(vid.length * 0.5));
    await (await phone2.$('#send-file')).uploadFile(file('C'));
    await until(() => phone2.$eval('#library', (e) => /Film C/.test(e.textContent) && !/Film A/.test(e.textContent)), 20000, 'A removed');
    assert.ok(/Film B/.test(await phone2.$eval('#library', (e) => e.textContent)), 'B must be kept');
    ok('storage full: the video watched longest ago was removed automatically');

    await tv.evaluate(() => { window.__quota = 0; });
    await phone2.evaluate(() => {
      const li = Array.from(document.querySelectorAll('#library li')).find((x) => /Film B/.test(x.textContent));
      li.querySelector('.lib-del').click();
    });
    await until(() => phone2.$eval('#library', (e) => !/Film B/.test(e.textContent)), 5000, 'delete B');
    ok('deleting a video from the phone removes it from the TV');

    // Photos: a large one, a portrait one and a file that is not really a picture.
    const photo = async (name, w, h, colour) => {
      const b64 = await phone2.evaluate((w, h, colour) => {
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const g = c.getContext('2d'); g.fillStyle = colour; g.fillRect(0, 0, w, h);
        return c.toDataURL('image/jpeg', .9).split(',')[1];
      }, w, h, colour);
      let buf = Buffer.from(b64, 'base64');
      // Hidden data (EXIF) like a phone camera adds, to check that it never leaves the phone.
      const exif = Buffer.from('Exif\0\0SECRET-GPS-LOCATION');
      buf = Buffer.concat([buf.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, exif.length + 2]), exif, buf.subarray(2)]);
      fs.writeFileSync(path.join(TMP, name), buf);
      return path.join(TMP, name);
    };
    const p1 = await photo('IMG_1.jpg', 4000, 3000, '#c03030');
    const p2 = await photo('IMG_2.jpg', 900, 1600, '#3030c0');
    const bad = path.join(TMP, 'broken.jpg');
    fs.writeFileSync(bad, 'not a picture');
    const onTv = () => tv.evaluate(() => { const i = document.querySelector('#photo img:last-child'); return i ? i.naturalWidth + 'x' + i.naturalHeight : ''; });
    const title = (t) => until(() => phone2.$eval('#now-title', (e, t) => e.textContent === t, t), 8000, 'phone title ' + t);
    await shows(phone2, 'remote'); // Film C is still playing
    await phone2.click('#back');
    await shows(phone2, 'connected');
    await (await phone2.$('#send-photos')).uploadFile(p1, p2, bad);
    await until(async () => (await onTv()) === '2560x1920', 15000, 'first photo on the TV');
    await shows(phone2, 'remote');
    await title('Photo 1 of 2');
    ok('photos from the phone show on the TV, resized, and an unreadable file is skipped');
    const leaked = await tv.evaluate(async () => {
      const t = await (await fetch(document.querySelector('#photo img:last-child').src)).text();
      return t.indexOf('SECRET-GPS') !== -1;
    });
    assert.strictEqual(leaked, false, 'photo metadata must be removed');
    ok('hidden photo data (GPS location) is removed before sending');
    await phone2.click('#toggle');
    await until(() => phone2.$eval('#status-text', (e) => e.textContent === 'Paused on your TV'), 5000, 'slideshow paused');
    await phone2.click('#transport [aria-label="Next photo"]');
    await until(async () => (await onTv()) === '900x1600', 8000, 'next photo');
    await title('Photo 2 of 2');
    await phone2.click('#transport [aria-label="Previous photo"]');
    await until(async () => (await onTv()) === '2560x1920', 8000, 'previous photo');
    ok('previous, next and pause work for photos');
    await phone2.click('#toggle');
    await until(async () => (await onTv()) === '900x1600', 12000, 'slideshow moves on');
    ok('the slideshow moves to the next photo by itself');
    await phone2.click('#back');
    await until(() => phone2.$eval('#library', (e) => /2 photos/.test(e.textContent)), 5000, 'album row');
    await phone2.evaluate(() => Array.from(document.querySelectorAll('#library li')).find((x) => /2 photos/.test(x.textContent)).querySelector('.lib-del').click());
    await until(() => tv.evaluate(() => document.getElementById('idle').style.display !== 'none' && !document.querySelector('#photo img')), 5000, 'photos gone');
    await until(() => phone2.$eval('#library', (e) => !/photos/.test(e.textContent)), 5000, 'album deleted');
    ok('deleting the album stops the slideshow and removes the photos');

    await tv.close();
    await phone2.evaluate(() => { // skip the 20 s wait for a TV that is gone
      const real = Date.now; let skip = 0; Date.now = () => real() + skip; window.__skip = (ms) => { skip += ms; };
    });
    await until(() => phone2.$eval('#status-text', (e) => e.textContent === 'Reconnecting…'), 20000, 'reconnecting');
    await phone2.evaluate(() => window.__skip(9000));
    await shows(phone2, 'connecting');
    await phone2.evaluate(() => window.__skip(20000));
    await shows(phone2, 'error');
    ok('TV gone: the phone shows reconnecting, connecting, then "Can\'t find your TV"');
    await phone2.click('#retry');
    await shows(phone2, 'connecting');
    await phone2.click('#cancel');
    await shows(phone2, 'home');
    ok('Try again and Cancel work');

    const errors = logs.filter((l) => /PAGE ERROR|console\.error/.test(l) && !/Failed to load resource/.test(l));
    assert.deepStrictEqual(errors, [], 'no page errors');
    ok('no JavaScript errors on either page');
    console.log('\nAll ' + step + ' end-to-end checks passed.');
  } catch (err) {
    console.error('\nE2E FAILED: ' + (err.stack || err));
    console.error('--- browser logs ---\n' + logs.slice(-40).join('\n'));
    process.exitCode = 1;
  } finally {
    await browser.close();
    server.kill();
    fs.rmSync(TMP, { recursive: true, force: true });
  }
})();
