# Classic mode (server-based)

Before the WebRTC version, MyCast streamed everything through a Node server on your computer. That version is still included, under `classic/`, and served by `npm start`:

- Phone: `http://<computer-ip>:3000/classic`
- TV: `http://<computer-ip>:3000/classic/tv`

It is useful when you want a **media library on a computer** (a folder of movies) instead of sending from the phone.

## What it does

- Lists videos from `MEDIA_DIR` (default `./media`; several folders can be separated with `:`), with matching `.srt` subtitles converted to WebVTT.
- Phone → computer uploads that can play on the TV while uploading, and that resume after interruptions.
- Keeps a Mac awake while the server runs (`caffeinate`). Set `KEEP_AWAKE=0` to disable.
- Not published by static hosts: it needs `server.js`.

```bash
MEDIA_DIR="$HOME/Movies:/Volumes/USB/Films" npm start
```

## Running the server on Android (Termux)

```bash
pkg install nodejs git
git clone https://github.com/<you>/mycast.git && cd mycast
npm install --omit=dev
npm start
```

Termux: run `termux-wake-lock` so Android doesn't stop the server.
