# Contributing to MyCast

Thanks for helping! Bug reports, device test reports ("works on my Xiaomi TV box") and pull requests are all welcome.

## Ground rules

- **No build step.** The pages in `public/` are plain HTML + ES2018 JavaScript, so they run on old TV browsers (Chrome ~70 on Android 10). Avoid optional chaining (`?.`), `??`, class fields, top-level `await`, and ES modules in browser code.
- **No new runtime dependencies** without a good reason. The server depends only on `ws`.
- **Relative paths** in `public/` (`config.js`, not `/config.js`), so the app works from a sub-folder.
- Keep the UI simple, fast and readable from a couch.

## Setup

```bash
npm install
npm start           # http://localhost:3000 (phone) and /tv (TV)
```

Open the TV page and the phone page in two different browser profiles (or one normal and one private window) to simulate two devices.

## Tests

```bash
npm test            # server: static files, path traversal, relay, uploads
npm run test:e2e    # real browser: pairing, QR, sending, playback, controls, cleanup
```

Please run both before opening a PR. If you change the UI, update the selectors in `test/e2e.test.js`, and refresh the screenshots with `node scripts/screenshots.js`.

## Pull requests

- One topic per PR, with a short description of what and why.
- Mention which devices or browsers you tested on.
- For UI changes, include a screenshot.
