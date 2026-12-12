# Security

## Reporting a vulnerability

Please **don't open a public issue** for security problems. Use GitHub's "Report a vulnerability" (Security tab → Advisories) on this repository. You'll get an answer within a few days.

## Design notes

- **Videos stay local.** Video data travels only over the WebRTC data channel between phone and TV (DTLS-encrypted). It is stored in the TV browser's IndexedDB.
- **Pairing data.** Pairing messages (WebRTC session descriptions and ICE candidates, which include local IP addresses) pass through the pairing server: by default the public PeerJS server (`0.peerjs.com`), or your own PeerJS server, Firebase Realtime Database, or the local Node server. No video or command data goes through it. With Firebase, each message is deleted by its receiver after reading, and the database rules (`database.rules.json`) only allow writes to 6-digit rooms, with size limits.
- **Who can control the TV?** Anyone who knows the 6-digit code *and* can reach the TV peer-to-peer. In practice that means someone on the same network. Open the TV with `?newcode` to get a new code.
- **"Open as website"** asks for confirmation on the phone and accepts only http(s) URLs.
- **Local server.** `server.js` blocks path traversal, limits WebSocket message size, and binds to all interfaces (`0.0.0.0`) so the TV can reach it. Only run it on trusted networks: it has no authentication, and classic mode lets anyone on the network upload to and delete from the media folder.
- **Firebase config in `config.js`** is public by design. Restrict the API key to your domain, and keep the provided database rules.
