# Troubleshooting

**The phone says "Looking for the TV…" forever**
- Is the TV page open, with the same code? The code is on the TV's start screen.
- Are both devices on the **same Wi-Fi**? Guest networks and "AP isolation" block device-to-device traffic. Mobile data on the phone also won't work for sending files.
- Some routers block peer-to-peer traffic between wired and wireless devices. Try both on Wi-Fi.
- Tap the status chip at the top of the phone page to retry.

**Scanning the QR code opens `localhost` / a page that doesn't load**
- In local mode, open the TV page via the address the server prints (`http://192.168.x.x:3000/tv`), or use a recent version of MyCast. The TV then asks the server for its Wi-Fi address automatically.
- Behind unusual networks (VPN, several network cards), force the address: `…/tv?phone=http://192.168.1.50:3000/`.

**"This page is not on https://, so videos sent from the phone cannot play here"**
The TV is on plain `http://<ip>`. Service workers need https. Host MyCast (see [hosting](hosting.md)), or test on one computer with `http://localhost:3000/tv`.

**The video doesn't play / black screen**
- The TV browser can't decode the format. MP4 with H.264 video and AAC audio works everywhere. HEVC/H.265, AC3/DTS audio, and some MKV files often don't. Convert with HandBrake (preset "Fast 1080p30").
- Press OK on the TV remote once: browsers block sound and full screen until the first key press.

**No sound**
Autoplay rules started the video muted. Press any key or click once on the TV; the page shows "Sound on".

**Sending stops when I lock the phone**
That's expected until the send reaches 100%: a locked phone stops running web pages. MyCast keeps the screen awake while sending (https only). Unlock, and it resumes from where it stopped. The TV keeps playing what it already has.

**The TV ran out of space**
Old videos are removed automatically (least recently watched first). You can also delete them from the phone under "On the TV". Browsers give a site a share of free disk space, so freeing space on the TV box helps.

**"Could not start pairing" (TV) / "Pairing service unavailable" (phone)**
`public/config.js` has an incomplete Firebase config, or the database rules weren't published. See [hosting](hosting.md).

**Debug logs**
Run `localStorage.mycastDebug = '1'` in the browser console (TV or phone), then reload. Remote-debug an Android TV box from a computer with `chrome://inspect`.
