# Hosting MyCast

MyCast is a static site (`public/`). Hosting it gives you **https**, which the TV needs to store videos (service worker, IndexedDB persistence) and the phone needs to keep its screen on while sending.

A static host has no server of its own, so the phone and TV need a meeting point to find each other. MyCast uses a free **Firebase Realtime Database** for that. It carries only small pairing messages (WebRTC offers and answers). Videos and remote commands go directly between the devices over your Wi-Fi.

## 1. Create the pairing database (free, about 5 minutes)

1. Go to the [Firebase console](https://console.firebase.google.com/) and **Add project**. Analytics isn't needed.
2. **Build → Realtime Database → Create database**. Pick a location and start in **locked mode**.
3. Open the **Rules** tab, paste the contents of [`database.rules.json`](../database.rules.json) and **Publish**. These rules only allow short-lived messages in 6-digit rooms; everything else is denied.
4. **Project settings (gear) → Your apps → Web (`</>`)**. Register an app (no hosting needed here) and copy the `firebaseConfig` values.
5. Put them in [`public/config.js`](../public/config.js):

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

These values are **not secrets**: every Firebase web app sends them to the browser. Access is controlled by the database rules. For extra safety, restrict the API key to your site's domain in Google Cloud console → APIs & Services → Credentials → the "Browser key" → Website restrictions.

The free Spark plan (1 GB stored, 10 GB/month transfer) is far more than pairing needs.

## Netlify

`netlify.toml` is included: it publishes `public/`, has no build step, and maps `/tv` to `tv.html`.

1. Push the repo, with your `public/config.js`, to GitHub.
2. In [app.netlify.com](https://app.netlify.com/): **Add new site → Import an existing project → GitHub**, then pick the repo.
3. Leave the build command empty. The publish directory comes from `netlify.toml` (`public`). Click **Deploy**.
4. Open `https://<your-site>.netlify.app/tv` on the TV and scan the QR code with your phone.

No Git? Drag the `public` folder onto **Sites → Add new site → Deploy manually**.

Every push to GitHub redeploys automatically. Optionally set a custom domain under **Domain management**.

## Firebase Hosting

`firebase.json` is included.

```bash
npm install -g firebase-tools
firebase login
firebase use --add            # pick your project
firebase deploy               # deploys hosting + database rules
```

Open `https://<project>.web.app/tv` on the TV.

## Other hosts

Publish the `public/` folder as-is. There is no build step.

- **GitHub Pages:** Settings → Pages → deploy from a branch, or a workflow that uploads `public/`. Sub-folder URLs like `https://you.github.io/mycast/` work, because every path in the app is relative. Open `…/mycast/tv.html` on the TV (GitHub Pages has no `/tv` rewrite).
- **Vercel:** import the repo, set **Output directory** to `public`, framework "Other".
- **Cloudflare Pages:** build command empty, output directory `public`.

## Checklist when something doesn't work

- The TV shows **"Could not start pairing"** (phone: "Pairing service unavailable"): `config.js` is missing values, or the database rules weren't published.
- The phone stays on **"Looking for the TV…"**: is the TV page open, and are both on the same Wi-Fi? See [troubleshooting](troubleshooting.md).
- You changed `config.js` and nothing happened: hard-reload the TV page. HTML/JS are served with `no-cache` headers, but some TV browsers cache aggressively.
