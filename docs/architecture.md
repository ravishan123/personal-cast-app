# Architecture

![MyCast system architecture](images/architecture.png)

Editable source: [architecture.svg](images/architecture.svg).

## Pieces

| File | Role |
| --- | --- |
| `public/tv.html` | TV receiver: players (video/HLS/YouTube), YouTube-style controls, video storage, chunk scheduler, WebRTC answerer |
| `public/index.html` | Phone remote: pairing, now playing, sending files, library, links |
| `public/sw.js` | Service worker: serves stored videos at `cast/v/<id>` with HTTP Range |
| `public/js/signal.js` | Pairing (PeerJS, Firebase or local WebSocket) and a small WebRTC wrapper |
| `server.js` | Optional local server: static files, pairing relay, `/api/info`, classic mode |

## Pairing

The TV picks a random 6-digit room code (kept in `localStorage`, so it survives reloads; `?newcode` makes a new one) and shows it as text and as a QR code for `<site>/?code=<room>`.

`connectSignal()` picks one of three ways to introduce the devices:

1. **Firebase**, if `config.js` has a `firebase` config. Each device has a mailbox `rooms/<room>/inbox/<id>` (the TV's id is `tv`, phones use a random id). A message is `{f: from, d: JSON data, t: timestamp}`, and the receiver deletes each message after reading. See `database.rules.json`.
2. **Local**, if the page is served by the MyCast Node server (`GET api/info` answers with JSON). The same mailbox messages go over its WebSocket (`{type:'signal', room, from, to, msg}`). When the TV page runs on `localhost`, it puts the computer's LAN address from `api/info` into the QR code.
3. **PeerJS** otherwise (static hosts). The TV registers as `mycast-<room>-tv` on the PeerJS server, and the phone as `mycast-<room>-<phoneId>-<random>`. The public server only relays genuine PeerJS connection messages, so here PeerJS itself negotiates the WebRTC connection (with trickle ICE). Both sides then open the `ctrl` and `data` channels on it as negotiated channels (ids 10 and 11). The PeerJS library is loaded only in this mode, because it needs Chrome 80+.

`config.js` can force a mode (`signal: 'peerjs' | 'local'`) or point PeerJS at your own server (`peerjs: {host, port, path, key, secure}`).

The phone can open the QR link with its camera app, or scan it inside MyCast (needs https). The scanner uses the browser's `BarcodeDetector`, or `vendor/jsQR.js` where that is missing (iPhones). It is loaded only when needed.

## Phone screens

`index.html` shows one `[data-screen]` section at a time, picked by `pickScreen()`:

- **No TV chosen:** `choose` (first visit only), `home`, `scan` or `code`, set by the buttons.
- **TV chosen, not connected:** `connecting` for up to 20 s, then `error`. It keeps trying in the background, and moves on by itself when the TV answers. A drop shorter than 8 s keeps the current screen and only shows "Reconnecting…".
- **Connected:** `remote` while something is on the TV, otherwise `connected`.

Both pages open with the logo animation in `js/splash.js`. Pairing starts behind it.

## Connection

The phone makes the WebRTC offer, with two data channels:

- `ctrl`: JSON commands and status (`load`, `play`, `pause`, `seek` (`by` seconds, or `to` a position), `volume`, `stop`, `offer-file`, `play-file`, `delete-file`, `get-library`; TV → phone: `status`, `library`, `file-ack`, `need`).
- `data`: binary video chunks.

In the mailbox modes, ICE is non-trickle (gather up to 3 s, then send one SDP). The offer carries a nonce so stale answers are ignored. STUN is `stun.l.google.com`; on the same LAN, host candidates connect directly.

Keeping the connection stable:

- Each browser tab has its own phone id, so two MyCast tabs on one phone don't replace each other.
- Once connected, the pairing line is not needed. If it drops, it is rebuilt in the background and the phone-TV connection is left alone.
- The TV only changes its code if another TV has held the same one for 90 s and no phone is connected.
- A short Wi-Fi drop gets 10 s to recover before the phone reconnects.

`npm run test:stability` checks these.

## Sending photos

The phone redraws each photo as a JPEG of at most 2560 px. This makes it small, turns HEIC into something the TV can show, and drops hidden data such as the GPS location. GIFs are sent unchanged. Photos use the same `offer-file` messages and storage as videos, plus `album` and `n` (position). The TV shows an album as a slideshow, where `seek` means previous or next. `delete-album` removes it. Photos are shown from a blob instead of the service worker, so they also work without https.

## Sending a video

1. The phone sends `offer-file {id, name, size, mime, title, subtitleVtt, play}`. The `id` is a hash of name + size + lastModified, so picking the same file again resumes it.
2. The TV frees space if needed (see cleanup), creates a record and replies `file-ack {id, h}` with a numeric handle `h`.
3. **The TV pulls.** It keeps up to 48 chunk requests in flight (`need {h, list}`), chosen by priority:
   1. chunks a pending video read is waiting for,
   2. chunks just after the playhead,
   3. everything else, in order.
4. The phone reads runs of up to 64 neighbouring chunks from the `File` and sends each as `[h u32][index u32][≤16 KB bytes]`, pausing when `bufferedAmount` > 1 MB.

**Why 16 KB chunks?** With ~63 KB messages, Chrome's SCTP stack stalled for seconds at a time. 16 KB messages give a steady ~30 MB/s on a LAN.

If the connection drops (phone locked, Wi-Fi blip), the phone reconnects and re-offers its files. The TV continues from the chunks it already has. After a phone refresh, the page has lost the `File` object, so it shows "choose the same video again to finish". The TV keeps playing whatever it already has.

## Storage and playback on the TV

- **IndexedDB** `files` holds the metadata plus a bitmap of received chunks. `chunks` holds `[id, index] → bytes`. Writes are batched every 250 ms.
- The **service worker** answers `cast/v/<id>` requests from the `<video>` element. It asks the TV page (via `postMessage` + `MessageChannel`) for metadata and 1 MB pieces, and supports `Range`/206, so seeking works. When bytes haven't arrived yet, the read waits and the scheduler fetches those chunks first.
- `navigator.storage.persist()` is requested so the browser doesn't evict videos.
- **Cleanup:** before accepting a new video, the TV checks `navigator.storage.estimate()`. If there isn't room, it deletes least-recently-watched videos (never the one playing, or one still being received). Every hour, videos not watched for 24 hours (`KEEP_HOURS`) are deleted.

## TV controls

`#chrome` holds the top and bottom bars. Mouse movement, keys and phone commands call `showChrome()`, which shows them for 3 s. While paused or ended, or while the pointer is over the bars, they stay visible. The cursor gets `cursor: none` after 3 s idle. Buttons swallow `mousedown`, so focus never lands on them and the remote's OK key always toggles playback.

## Compatibility choices

- ES2018, no modules, no build: Chrome 70-ish on Android 10 TV boxes.
- Players: native `<video>` for files, hls.js (jsDelivr) for `.m3u8` when there is no native HLS, YouTube IFrame API for YouTube.
- If autoplay with sound is blocked, playback starts muted and unmutes on the first key press.
