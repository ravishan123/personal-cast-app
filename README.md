<div align="center">

# MyCast

**Cast videos from your phone to any TV browser.**
Videos go straight over your Wi-Fi with WebRTC. No app, no account, no upload to the cloud.

<img src="docs/images/tv-pairing.png" width="720" alt="The TV waiting to connect, with a QR code and a 6-digit code">

</div>

| Phone remote | TV player |
| --- | --- |
| <img src="docs/images/phone-remote.png" width="280" alt="Phone remote: now playing, play/pause, volume, send a video"> | <img src="docs/images/tv-player.png" width="520" alt="TV player with YouTube-style controls"> |

## Features

- **Scan and cast.** The TV shows a QR code. Scan it with the phone camera and the remote opens, already connected. You can also scan it or type the code inside MyCast.
- **Videos from your phone, no upload.** Pick a video and it starts playing on the TV within seconds while the rest streams over Wi-Fi, directly phone → TV.
- **Lock your phone, keep watching.** The TV saves the video in its own browser storage. Once the send hits 100% the phone can lock, sleep or leave.
- **Automatic cleanup.** When TV storage runs low, the videos watched longest ago are removed. Videos not watched for 24 hours are cleared (change `KEEP_HOURS` in `public/tv.html`).
- **Photos too.** Share one photo, or several as a slideshow. They are resized for the TV, and hidden data such as your location is removed first.
- **Links too.** YouTube, `.mp4`/`.webm` and HLS (`.m3u8`) links.
- **Subtitles.** Select a `.srt` or `.vtt` file with the video (Sinhala and other scripts work).
- **A real TV player.** YouTube-style controls appear when the mouse moves or a remote key is pressed, then hide again along with the cursor. Includes a seek bar with preview time, ±10 s, volume, subtitles toggle and full screen.
- **Refresh-proof.** Reload the phone or the TV and everything reconnects. Playback is never interrupted.
- **Clean, dark UI.** One look on the phone and TV, with big touch targets.
- **Old TVs welcome.** Plain ES2018, no build step, works on Chrome for Android 10 TV boxes (hosted pairing via PeerJS needs Chrome 80+).

## Quick start (one computer)

```bash
git clone https://github.com/<you>/mycast.git
cd mycast
npm install
npm start
```

The server prints its addresses:

```
  TV (receiver):   http://192.168.1.247:3000/tv
  Phone (remote):  http://192.168.1.247:3000/
```

Open the TV address on the TV, then scan the QR code with your phone. If you open the TV page as `http://localhost:3000/tv`, the QR code still carries the computer's Wi-Fi address, so the phone can reach it.

> Local mode is great for trying MyCast out. Storing videos on the TV needs **https**, though: browsers only allow the service worker on https (or `localhost`). For real use, host it for free as described below.

## Host it for free (recommended)

MyCast is a static site, so any free host works, with **no setup**: deploy the `public/` folder and it works. Phone and TV are introduced by the free public [PeerJS](https://peerjs.com) server. Only a few small connection messages go through it; videos never leave your Wi-Fi. For extra reliability you can use your own Firebase or PeerJS server instead (see `public/config.js`).

- **Netlify:** connect the repo; `netlify.toml` is included. See [docs/hosting.md](docs/hosting.md#netlify).
- **Firebase Hosting:** `firebase deploy`; `firebase.json` is included. See [docs/hosting.md](docs/hosting.md#firebase-hosting).
- **GitHub Pages, Vercel, Cloudflare Pages:** publish the `public/` folder. See [docs/hosting.md](docs/hosting.md#other-hosts).

Then open `https://your-site/tv` on the TV and scan the QR code with your phone.

## Using it

**On the TV:** open `/tv` and press OK on the remote once, which allows sound and full screen. Then:

| Key | Action |
| --- | --- |
| OK / Enter / Space / K | Play / pause |
| ← / → (J / L) | Back / forward 10 s |
| ↑ / ↓ | Show the controls |
| F | Full screen |
| M | Mute |
| C | Subtitles on/off |

With a mouse: move it to show the controls, click the picture to play/pause, double-click for full screen, and drag the seek bar.

**On the phone:** tap **Choose from phone**, or paste a link and tap **Cast to TV**. Tip: "Add to Home Screen" makes it feel like an app.

## What it can't do

- **DRM streaming services** (Netflix, Prime Video, Disney+, …) are encrypted and can't be cast this way. Use the TV's own app for those.
- **Video formats** are whatever the TV's browser can play: MP4 (H.264/AAC) is the safest. Some MKV/HEVC files won't play in Chrome.
- **Phone and TV must be on the same network** when sending videos. Links (YouTube, mp4, HLS) play from the internet.
- **TV storage** is limited by the browser (often a few GB up to a share of free disk space).

## How it works

```
 Phone ──── pairing messages ────► PeerJS server (or Firebase / the local Node server) ◄──── TV
   │                                                                              ▲
   └──────────── WebRTC data channel, directly over your Wi-Fi ───────────────────┘
                 (control messages + 16 KB video chunks the TV asks for)

 TV: chunks → IndexedDB → service worker serves /cast/v/<id> with Range → <video>
```

![MyCast system architecture](docs/images/architecture.png)

Details are in [docs/architecture.md](docs/architecture.md).

## Development

```bash
npm start            # local server on :3000 (pairing via WebSocket, no Firebase needed)
npm test             # server tests
npm run test:stability   # checks that a connection stays up (two tabs, pairing server trouble)
npm run test:e2e     # real-browser test: pairs a TV and a phone, sends videos, checks everything
MYCAST_SIGNAL=peerjs npm run test:e2e   # the same, pairing through the public PeerJS server
node scripts/screenshots.js   # regenerate docs/images
```

The end-to-end test needs Chrome, Chromium, Edge or Brave. Set `CHROME_PATH` if it isn't found.

Project layout:

```
public/            the app (this is what gets hosted)
  index.html       phone remote
  tv.html          TV receiver
  sw.js            service worker: plays stored videos with seeking
  js/splash.js     opening logo animation, shared by both pages
  js/signal.js     pairing (Firebase or local) + WebRTC helpers
  config.js        your Firebase config (null = local mode)
  assets/          logo files and the shared colours and fonts (brand.css)
  vendor/          qrcode-generator, PeerJS (both MIT), jsQR (Apache 2.0)
server.js          local server: static files + pairing relay (+ classic mode)
classic/           older server-based version, see docs/classic.md
test/              server and end-to-end tests
docs/              hosting, architecture, troubleshooting
```

More docs: [Troubleshooting](docs/troubleshooting.md) · [Classic server mode](docs/classic.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## License

[MIT](LICENSE). Includes [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) by Kazuhiko Arase and [PeerJS](https://github.com/peers/peerjs) by Michelle Bu, Eric Zhang and contributors (both MIT).
