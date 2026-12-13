'use strict';

// Connection stability: once a phone and TV are connected, they must stay connected.
// Each case counts how often the connection drops. Run with: npm run test:stability
// (needs Chrome, Chromium, Edge or Brave; the PeerJS cases also need internet).

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.join(__dirname, '..');
const PORT = 46500 + Math.floor(Math.random() * 400);
const BASE = 'http://localhost:' + PORT;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const BROWSERS = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].filter(Boolean);
let failed = 0;

function check(name, drops, extra) {
  const bad = drops !== 0 || extra === false;
  if (bad) failed++;
  console.log('  ' + (bad ? '✗' : '✓') + ' ' + name + ' (' + drops + ' drops)');
}

// Runs in the page: counts closed "ctrl" channels and lets the test break pairing sockets.
function hooks() {
  window.__drops = 0;
  const RealPC = window.RTCPeerConnection;
  window.RTCPeerConnection = function (c) {
    const pc = new RealPC(c);
    const track = (ch) => {
      if (ch.label !== 'ctrl') return;
      ch.addEventListener('open', () => { ch.wasOpen = true; });
      ch.addEventListener('close', () => { if (ch.wasOpen) window.__drops++; });
    };
    const create = pc.createDataChannel.bind(pc);
    pc.createDataChannel = (...a) => { const ch = create(...a); track(ch); return ch; };
    pc.addEventListener('datachannel', (e) => track(e.channel));
    // Closing our own side fires no "close" event in time, so count that as well.
    const close = pc.close.bind(pc);
    pc.close = () => { if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') window.__drops++; close(); };
    return pc;
  };
  window.RTCPeerConnection.prototype = RealPC.prototype;

  const RealWS = window.WebSocket;
  window.__sockets = [];
  window.__mode = 'ok'; // 'taken': the pairing server says our id is still in use; 'down': it cannot be reached
  window.WebSocket = function (url, p) {
    if (window.__mode === 'ok') { const ws = new RealWS(url, p); window.__sockets.push(ws); return ws; }
    const fake = { readyState: 0, send() {}, close() { this.readyState = 3; } };
    const down = window.__mode === 'down';
    setTimeout(() => {
      if (!down && fake.onopen) { fake.readyState = 1; fake.onopen({}); }
      if (!down && fake.onmessage) fake.onmessage({ data: '{"type":"ID-TAKEN"}' });
      if (down && fake.onerror) fake.onerror({});
      if (down && fake.onclose) { fake.readyState = 3; fake.onclose({}); }
    }, 100);
    return fake;
  };
  Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
}

(async () => {
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), KEEP_AWAKE: '0' }),
  });
  await new Promise((r) => server.stdout.on('data', (c) => /TV \(receiver\)/.test(String(c)) && r()));
  const browser = await puppeteer.launch({
    executablePath: BROWSERS.find((p) => fs.existsSync(p)), headless: true,
    args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  });

  const open = async (ctx, signal, url) => {
    const p = await ctx.newPage();
    await p.evaluateOnNewDocument(hooks);
    if (signal) {
      await p.setRequestInterception(true);
      p.on('request', (r) => (new URL(r.url()).pathname === '/config.js'
        ? r.respond({ contentType: 'text/javascript', body: 'window.MYCAST_CONFIG = { signal: "' + signal + '" };' }) : r.continue()));
    }
    await p.goto(BASE + url);
    return p;
  };
  const connected = (p) => p.$eval('#status', (e) => /ok|live/.test(e.className));
  const ready = async (p) => {
    await p.waitForFunction(() => /ok|live/.test(document.getElementById('status').className), { timeout: 40000 });
    await wait(500);
    await p.evaluate(() => { window.__drops = 0; });
  };
  const tvCode = async (tv) => {
    await tv.waitForFunction(() => /^\d{3} \d{3}$/.test(document.getElementById('code').textContent));
    return (await tv.$eval('#code', (e) => e.textContent)).replace(' ', '');
  };
  const drops = (p) => p.evaluate(() => window.__drops);

  try {
    { // The same phone with MyCast open in two tabs, as after scanning the QR code twice.
      const tv = await open(await browser.createBrowserContext(), '', '/tv');
      const code = await tvCode(tv);
      const ctx = await browser.createBrowserContext();
      const a = await open(ctx, '', '/?code=' + code);
      await ready(a);
      const b = await open(ctx, '', '/?code=' + code);
      await ready(b);
      await wait(12000);
      check('two MyCast tabs on one phone stay connected', (await drops(a)) + (await drops(b)), (await connected(a)) && (await connected(b)));

      // Reloading must not leave a ghost phone behind for long.
      await b.goto('about:blank'); // runs the page's closing code, like closing the tab
      await b.close();
      await a.reload();
      await ready(a);
      await wait(1500);
      const title = await tv.$eval('#idle-title', (e) => e.textContent);
      check('after a reload the TV counts one phone: "' + title + '"', await drops(a), title === 'Phone connected');
    }

    for (const side of ['tv', 'phone']) {
      for (const mode of ['ok', 'taken', 'down']) { // how the pairing server answers the reconnect
        const tv = await open(await browser.createBrowserContext(), 'peerjs', '/tv');
        const code = await tvCode(tv);
        const phone = await open(await browser.createBrowserContext(), 'peerjs', '/?code=' + code);
        const t0 = Date.now();
        await ready(phone);
        const took = (Date.now() - t0) / 1000;
        if (side === 'tv' && mode === 'ok') check('online pairing is quick: ' + took.toFixed(1) + ' s', 0, took < 8);
        await tv.evaluate(() => { window.__drops = 0; });
        const p = side === 'tv' ? tv : phone;
        await p.evaluate((m) => { window.__mode = m; window.__sockets.forEach((s) => s.close()); }, mode);
        await wait(mode === 'taken' && side === 'tv' ? 45000 : 14000);
        const sameCode = (await tvCode(tv)) === code;
        check('PeerJS pairing line lost on the ' + side + ', server then "' + mode + '"' + (sameCode ? '' : ', TV CODE CHANGED'),
          (await drops(phone)) + (await drops(tv)), sameCode && (await connected(phone)));
        if (mode !== 'ok') { // and it recovers: a new phone can still pair
          await p.evaluate(() => { window.__mode = 'ok'; });
          const late = await open(await browser.createBrowserContext(), 'peerjs', '/?code=' + (await tvCode(tv)));
          const ok = side === 'phone' || await ready(late).then(() => true, () => false);
          check('  a new phone can pair afterwards', 0, ok);
          await late.close();
        }
        await tv.close();
        await phone.close();
      }
    }
  } finally {
    await browser.close();
    server.kill();
  }
  console.log(failed ? '\n' + failed + ' stability checks FAILED.' : '\nAll stability checks passed.');
  process.exitCode = failed ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
