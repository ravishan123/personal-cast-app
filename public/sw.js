// MyCast service worker (TV page).
//
// The TV stores received videos in the browser (IndexedDB). A <video> element can only
// play a URL, so this worker answers requests for cast/v/<fileId> by asking the TV page
// for the bytes. It supports Range requests, so seeking works, and it can serve a video
// while it is still arriving: the page simply waits until the requested bytes are there.
'use strict';

const PIECE = 1024 * 1024; // bytes per read from the page

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// The TV page pings regularly; handling a message keeps this worker alive during long playback.
self.addEventListener('message', (event) => {
  if (event.data && event.data.op === 'ping' && event.ports[0]) event.ports[0].postMessage('pong');
});

// Videos live under <scope>/cast/v/<fileId>, so the app also works from a sub-folder
// (for example GitHub Pages: https://user.github.io/mycast/).
const CAST_PATH = new URL('cast/v/', self.registration.scope).pathname;

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(CAST_PATH)) return;
  event.respondWith(serve(event, decodeURIComponent(url.pathname.slice(CAST_PATH.length))));
});

function ask(client, msg) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (e) => resolve(e.data);
    client.postMessage(msg, [channel.port2]);
  });
}

async function findClient(event) {
  let client = event.clientId ? await self.clients.get(event.clientId) : null;
  if (!client) {
    const all = await self.clients.matchAll({ type: 'window' });
    client = all.find((c) => /\/tv(\.html)?$/.test(new URL(c.url).pathname)) || all[0];
  }
  return client;
}

async function serve(event, fileId) {
  const client = await findClient(event);
  if (!client) return new Response('The TV page is not open', { status: 503 });
  const meta = await ask(client, { op: 'meta', id: fileId });
  if (!meta) return new Response('Not found', { status: 404 });

  const size = meta.size;
  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = event.request.headers.get('range');
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m && m[1] === '' && m[2] !== '') {
      start = Math.max(0, size - Number(m[2]));
    } else if (m && m[1] !== '') {
      start = Number(m[1]);
      if (m[2] !== '') end = Math.min(Number(m[2]), size - 1);
    }
    if (!m || start > end || start >= size) {
      return new Response('', { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
    }
    status = 206;
  }

  const reqId = Math.random().toString(36).slice(2);
  let pos = start;
  const body = new ReadableStream({
    pull(controller) {
      if (pos > end) {
        controller.close();
        return undefined;
      }
      const until = Math.min(end + 1, pos + PIECE);
      return ask(client, { op: 'read', id: fileId, start: pos, end: until, reqId }).then((reply) => {
        if (!reply || !reply.data) {
          controller.error(new Error('read failed'));
          return;
        }
        pos += reply.data.byteLength;
        controller.enqueue(new Uint8Array(reply.data));
      });
    },
    cancel() {
      client.postMessage({ op: 'cancel', reqId });
    }
  });

  const headers = {
    'Content-Type': meta.mime || 'video/mp4',
    'Content-Length': String(end - start + 1),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store'
  };
  if (status === 206) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  return new Response(body, { status, headers });
}
