# Hosting MyCast

MyCast is a static site (`public/`), with no build step and **nothing to configure**. Hosting gives you **https**, which the TV needs to store videos (service worker, IndexedDB) and the phone needs to keep its screen on while sending.

Phone and TV are introduced by the free public [PeerJS](https://peerjs.com) server (`0.peerjs.com`). It only passes the few small messages needed to start a WebRTC connection. Videos and remote commands then go directly between the devices over your Wi-Fi.

## Netlify

`netlify.toml` is included: it publishes `public/`, has no build step, and maps `/tv` to `tv.html`.

1. Push the repo to GitHub.
2. In [app.netlify.com](https://app.netlify.com/): **Add new site → Import an existing project → GitHub**, then pick the repo.
3. Leave the build command empty. The publish directory comes from `netlify.toml` (`public`). Click **Deploy**.
4. Open `https://<your-site>.netlify.app/tv` on the TV and scan the QR code with your phone.

No Git? Drag the `public` folder onto **Sites → Add new site → Deploy manually**.

Every push to GitHub redeploys automatically.

## Firebase Hosting

`firebase.json` is included.

```bash
npm install -g firebase-tools
firebase login
firebase use --add            # pick your project
firebase deploy --only hosting
```

## Other hosts

Publish the `public/` folder as-is.

- **GitHub Pages:** Settings → Pages → deploy from a branch, or a workflow that uploads `public/`. Sub-folder URLs like `https://you.github.io/mycast/` work, because every path in the app is relative. Open `…/mycast/tv.html` on the TV (GitHub Pages has no `/tv` rewrite).
- **Vercel:** import the repo, set **Output directory** to `public`, framework "Other".
- **Cloudflare Pages:** build command empty, output directory `public`.

## Optional: more reliable pairing

The public PeerJS server is free and run by volunteers, so it is occasionally slow or down. If that bothers you, point MyCast at a service you control in `public/config.js`.

### Your own PeerJS server

Run [peerjs-server](https://github.com/peers/peerjs-server) anywhere (for example `npx peer --port 9000`, or a free Render/Fly.io instance), then:

```js
window.MYCAST_CONFIG = {
  peerjs: { host: 'peer.example.com', port: 443, path: '/', key: 'peerjs', secure: true }
};
```

### Firebase Realtime Database (free)

1. [Firebase console](https://console.firebase.google.com/) → **Add project**.
2. **Build → Realtime Database → Create database**, in locked mode.
3. In the **Rules** tab, paste [`database.rules.json`](../database.rules.json) and click **Publish**.
4. **Project settings → Your apps → Web (`</>`)**: register an app and copy the config.
5. In `public/config.js`:

```js
window.MYCAST_CONFIG = {
  firebase: {
    apiKey: "AIza…",
    authDomain: "your-project.firebaseapp.com",
    databaseURL: "https://your-project-default-rtdb.firebaseio.com",
    projectId: "your-project",
    appId: "1:…:web:…"
  }
};
```

These values are not secrets: every Firebase web app sends them to the browser, and the database rules control access. You can also restrict the API key to your domain in Google Cloud console.

## Checklist when something doesn't work

- The phone stays on **"Looking for the TV…"**: is the TV page open and showing "Waiting for your phone"? Are both on the same Wi-Fi? See [troubleshooting](troubleshooting.md).
- The TV shows **"Offline"**: the pairing server can't be reached. Check the internet connection. If the public PeerJS server is down, wait a bit or use one of the options above.
- You changed `config.js` and nothing happened: hard-reload the pages. HTML/JS are served with `no-cache` headers, but some TV browsers cache aggressively.
