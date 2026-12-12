# MyCast

Send video links from your phone to a TV box on the same Wi-Fi. The TV box only needs Chrome; an old Android 10 box works.

```
 Phone (/)  ──ws──►  Node server  ──ws──►  TV (/tv)
   remote    ◄──────  relay      ◄──────  receiver (status)
```

- **Server** (`server.js`): plain Node `http` plus the `ws` package. It serves `public/` and forwards each WebSocket message only to clients with the *other* role.
- **TV page** (`/tv`): a full-screen receiver. It plays mp4/webm files, HLS (`.m3u8`, via hls.js from jsDelivr) and YouTube links (watch, youtu.be, shorts, embed, live, via the YouTube IFrame API).
- **Phone page** (`/`): the remote control, which you can add to your home screen.

## Setup

You need **Node.js 14 or newer** on one always-on device on your network. The server is tiny, so a PC, a Raspberry Pi, a spare phone or the TV box itself (through Termux) all work.

### Option A: on a PC / Mac / Raspberry Pi

```bash
git clone <this repo> mycast && cd mycast
npm install
npm start
```

### Option B: on Android with Termux

Install **Termux** from F-Droid. The Play Store version is outdated. Then:

```bash
pkg update && pkg install nodejs git
git clone <this repo> mycast && cd mycast
npm install
npm start
```

You can run Termux on the TV box itself. Then the TV page is simply `http://localhost:3000/tv`. Run `termux-wake-lock` so Android does not stop the server in the background.

### Connect

On start the server prints something like:

```
  Phone (remote):  http://192.168.1.20:3000/
  TV (receiver):   http://192.168.1.20:3000/tv
```

1. **On the TV box**, open Chrome at the TV URL.
2. **Press OK on the TV remote once.** Chrome only allows sound and full screen after one key press on the page. If you skip this, videos start **muted**; press OK at any time to turn the sound on.
3. **On your phone**, open the phone URL. To install it, use the browser menu and pick **Add to Home screen**.
4. Paste a link and tap **Cast to TV**.

If the phone cannot connect, allow Node through the computer's firewall for port 3000 on private networks. Also make sure the phone is not on a guest Wi-Fi that isolates devices.

To use a different port, start the server with `PORT=8080 npm start`.

## Play your own video files

The phone remote has a **My videos** list. It shows every video in the server's *video folder*: `.mp4`, `.m4v`, `.webm`, `.mkv` and `.mov`, in subfolders too, newest first. Tap a video to play it on the TV. Seeking works, because the server supports HTTP range requests.

**Subtitles:** put a `.srt` or `.vtt` file next to the video and it shows on the TV automatically. These names all match `Movie.mp4`:
- `Movie.srt`
- `Movie.si.srt`
- `Movie Sinhala.srt`

If a folder has exactly one video and one subtitle file, they are paired even when the names differ. Videos with subtitles show a **CC** badge.

### Send a video from your phone (works like Chromecast)

Tap **▶ Send a video from this phone** and pick a video. To add subtitles, select a `.srt` file in the same picker.

1. The TV starts playing within seconds, while the rest of the video is still sending.
2. The part the TV needs next is sent first. If you skip ahead, that part jumps to the front of the queue.
3. **When the progress bar reaches 100%, the phone is no longer needed.** You can lock it, use other apps or leave. The TV plays from the server, just like a Chromecast plays from the internet.
4. If the phone locks before 100%, sending pauses. The TV keeps playing what has already arrived, then waits and shows a message. Unlock the phone and open MyCast: sending continues where it stopped, and the TV continues by itself.
5. If you close the page, pick the same video again. It continues instead of starting over. A video that was already fully sent plays immediately.

The finished video is saved in the `media/` folder and stays in **My videos**. Tap **✕** to delete videos you no longer need. A 1.5 GB movie takes a few minutes to send fully on good Wi-Fi.

You can also copy files straight into `media/` on the computer, then tap **Refresh**.

### If the server runs on a laptop

The server must stay awake. On a Mac, MyCast keeps the computer from sleeping while the server runs, using the built-in `caffeinate` tool. Locking the screen is fine. Closing the lid while on battery still puts the Mac to sleep, so keep it plugged in, or leave the lid open. Set `KEEP_AWAKE=0` to turn this off. On Windows or Linux, set the power settings so the computer never sleeps while plugged in.

The best always-on host is the **TV box itself**, using Termux and `termux-wake-lock`. Then nothing else has to stay awake.

### Way 2: run the server on the phone (Android, Termux), with no copying

The TV streams directly from the phone's storage:

```bash
pkg install nodejs git
termux-setup-storage            # allow Termux to read Downloads/Movies
git clone <this repo> mycast && cd mycast && npm install
termux-wake-lock                # keep running with the screen off
MEDIA_DIR=~/storage/downloads:~/storage/movies npm start
```

Separate several folders with `:`. Uploads go into the first folder.

On the phone, open `http://localhost:3000/`. On the TV, open the TV URL the server prints, which uses the phone's Wi-Fi address. The phone must stay on the same Wi-Fi while the video plays.

## Controls

| Phone button | Message sent |
| --- | --- |
| Cast to TV | `{"type":"load","url":"…"}` |
| −10s / +10s | `{"type":"seek","by":-10}` / `{"type":"seek","by":10}` |
| ❚❚ / ▶ | `{"type":"pause"}` / `{"type":"play"}` |
| Volume slider | `{"type":"volume","value":0.0–1.0}` |
| Stop | `{"type":"stop"}` (TV returns to the idle screen) |
| Open link as a website… | `{"type":"open","url":"…"}` |

The TV remote also works on the TV page: **OK** = play/pause, **◀ / ▶** = seek ±10 s.

Other features:
- The TV shows a title, time and progress bar overlay for a few seconds after each command, and whenever the video is paused.
- The TV sends a `status` message each second, so the phone can show what is playing.
- The server sends `{"type":"peers","tv":n,"phone":n}`, so each side knows whether the other is online.
- The phone remembers your last 10 links on that device.
- Opening `/?url=<link>` pre-fills the link box.
- Both pages reconnect automatically every 2 seconds.

### "Open link as a website"

This sends the TV browser to a normal site, for example primevideo.com. **The TV page then leaves MyCast, so the phone can no longer control it.** To come back, open the `/tv` URL on the TV again.

## Known limits

- **DRM services cannot be cast.** Prime Video, Netflix, Disney+ and similar services encrypt their streams, so a web page cannot play their video URLs. MyCast only works with open or non-DRM media: direct video files, HLS streams without DRM, and YouTube. Opening these services as a website with *Open link as a website* usually fails too, or plays only in low quality, in a TV-box browser.
  For Prime Video, use the official Prime Video app on the TV box if the Play Store offers it, or a device that supports Prime Video casting (Chromecast, Fire TV). Mirroring the phone screen usually shows a black picture for these apps.
- **Video and audio codecs.** Chrome plays H.264/AAC MP4 and VP9/Opus WebM well. An `.mkv` plays only if its codecs are supported: H.264 or HEVC video with AAC audio is usually fine. AC3, DTS or EAC3 audio often means **no sound**, and `.avi` is not supported. Old TV boxes may also struggle with HEVC or 4K. If a file fails, convert it to H.264/AAC MP4 with HandBrake or `ffmpeg`.
- **Subtitles must be Unicode.** Old Sinhala `.srt` files made for "FM" fonts (such as FMAbhaya) show as garbled Latin letters, because they are not real Unicode Sinhala. Use a Unicode version of the subtitle.
- **Some YouTube videos block embedding.** The TV then shows "The owner does not allow this video to be embedded". Age-restricted and members-only videos also fail.
- **Links that need a login or cookies** from your phone will not work, because the TV fetches the URL itself.
- **The video must be reachable from the TV box.** For example, `localhost` on your phone is not your phone from the TV's point of view.
- **No security.** Anyone on your Wi-Fi can open the remote, browse and play the videos in your video folders, upload files, and delete uploaded videos. Only run MyCast on a trusted home network, and never forward the port to the internet.
- **Home-screen install is basic.** Over plain `http://`, Chrome adds the remote as a home-screen shortcut rather than a full standalone app, because full PWA install needs HTTPS.
- **Internet access is needed** on the TV box for hls.js (jsDelivr CDN) and the YouTube player.

## Test

```bash
npm test
```

This starts the server on a random port and checks the following:
- `/` and `/tv` return HTTP 200, unknown paths return 404, and path-traversal attempts are refused.
- A phone message reaches the TV, is not echoed to the sender, and does not reach other phones.
- TV messages reach all phones but not the TV.
- Invalid messages are dropped, and unknown roles are rejected.
- The video list, seeking (range requests), `.srt` to WebVTT conversion, and upload rules all work, including blocking of path tricks.
- Send from phone: the TV can play while the video sends, a skip ahead makes that part send first, an interrupted send resumes, finished videos are saved and reused, and delete removes only uploaded videos.

## Files

```
package.json
server.js          static files, video library, uploads, WebSocket relay
public/tv.html     receiver (plain ES2018, no build step)
public/phone.html  remote (inline manifest, generated icons)
test.js            end-to-end test
media/             default video folder (created on start, not committed)
```
