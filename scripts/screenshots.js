'use strict';
// Regenerates the README screenshots in docs/images/. Run: node scripts/screenshots.js
// (needs Chrome/Chromium/Edge/Brave; set CHROME_PATH if it is not found).
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'images');
const PORT = 47000 + Math.floor(Math.random() * 1000);
const BASE = 'http://localhost:' + PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mycast-shots-'));
const splashDone = (p) => p.waitForFunction(() => !document.getElementById('splash'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const BROWSERS = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].filter(Boolean);

(async () => {
  fs.mkdirSync(path.join(TMP, 'media'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), MEDIA_DIR: path.join(TMP, 'media'), KEEP_AWAKE: '0' }),
  });
  await new Promise((r) => server.stdout.on('data', (c) => /TV \(receiver\)/.test(String(c)) && r()));
  const browser = await puppeteer.launch({
    executablePath: BROWSERS.find((p) => fs.existsSync(p)),
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--hide-scrollbars'],
  });
  try {
    const tv = await (await browser.createBrowserContext()).newPage();
    const phone = await (await browser.createBrowserContext()).newPage();
    await tv.setViewport({ width: 1600, height: 900 });
    await phone.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
    await phone.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);

    // A calm gradient "film" for the player screenshot.
    await phone.goto(BASE + '/');
    const b64 = await phone.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 1280; c.height = 720;
      const g = c.getContext('2d');
      const rec = new MediaRecorder(c.captureStream(30), { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 3000000 });
      const parts = []; rec.ondataavailable = (e) => parts.push(e.data);
      let n = 0;
      const t = setInterval(() => {
        n++;
        const gr = g.createLinearGradient(0, 0, 1280, 720);
        gr.addColorStop(0, 'hsl(' + (210 + n % 40) + ',70%,22%)'); gr.addColorStop(1, 'hsl(' + (260 + n % 40) + ',60%,45%)');
        g.fillStyle = gr; g.fillRect(0, 0, 1280, 720);
        g.fillStyle = 'rgba(255,255,255,.85)'; g.beginPath(); g.arc(900, 260, 90, 0, 7); g.fill();
        g.fillStyle = 'rgba(0,0,0,.35)'; g.beginPath(); g.moveTo(0, 720); g.lineTo(380, 420); g.lineTo(700, 560); g.lineTo(1000, 380); g.lineTo(1280, 600); g.lineTo(1280, 720); g.fill();
      }, 33);
      rec.start(500); await new Promise((r) => setTimeout(r, 12000)); rec.stop();
      await new Promise((r) => { rec.onstop = r; }); clearInterval(t);
      const buf = new Uint8Array(await new Blob(parts).arrayBuffer());
      let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      return btoa(s);
    });
    fs.writeFileSync(path.join(TMP, 'media', 'Big Sky.webm'), Buffer.from(b64, 'base64'));

    await tv.goto(BASE + '/tv');
    await tv.waitForFunction(() => /^\d{3} \d{3}$/.test(document.getElementById('code').textContent));
    await splashDone(tv);
    await tv.evaluate(() => { document.getElementById('hint').hidden = true; });
    await wait(1600); // let the entrance animations finish
    await tv.screenshot({ path: path.join(OUT, 'tv-pairing.png') });

    await phone.evaluate(() => {
      localStorage.clear();
      localStorage.setItem('mycast.history', JSON.stringify(['https://www.youtube.com/watch?v=aqz-KE-bpKQ', 'https://example.com/live/stream.m3u8']));
    });
    await phone.evaluate(() => localStorage.setItem('mycast.phone.seen', '1'));
    await phone.reload();
    await splashDone(phone);
    await wait(900);
    await phone.screenshot({ path: path.join(OUT, 'phone-pair.png') });

    const code = (await tv.$eval('#code', (e) => e.textContent)).replace(' ', '');
    await phone.click('[data-screen=home] [data-go=code]');
    await phone.type('#code input', code);
    await phone.waitForFunction(() => document.getElementById('status-text').textContent === 'Connected', { timeout: 15000 });
    await phone.type('#url', BASE + '/media/0/Big%20Sky.webm');
    await phone.click('#cast');
    await tv.waitForFunction(() => document.getElementById('video').currentTime > 3, { timeout: 15000 });
    await phone.waitForFunction(() => document.getElementById('now-title').textContent === 'Big Sky', { timeout: 15000 });
    await phone.evaluate(() => { document.getElementById('url').value = ''; document.activeElement.blur(); window.scrollTo(0, 0); });
    await wait(1200);
    await phone.screenshot({ path: path.join(OUT, 'phone-remote.png') });

    // MediaRecorder files report no duration; make the browser work it out (real videos have one).
    await tv.evaluate(() => new Promise((r) => {
      const v = document.getElementById('video');
      v.addEventListener('durationchange', function f() { if (isFinite(v.duration)) { v.removeEventListener('durationchange', f); v.currentTime = 4.2; r(); } });
      v.currentTime = 1e9;
    }));
    await wait(800);
    await tv.mouse.move(800, 450); await tv.mouse.move(820, 460);
    await tv.mouse.move(700, 852);
    await wait(500);
    await tv.screenshot({ path: path.join(OUT, 'tv-player.png') });
    console.log('Screenshots written to docs/images/');
  } finally {
    await browser.close();
    server.kill();
    fs.rmSync(TMP, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
