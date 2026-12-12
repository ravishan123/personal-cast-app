// MyCast settings. The defaults work everywhere; you don't need to change anything.
//
// How the phone and TV find each other (only for that; videos always go directly over Wi-Fi):
//   - Served by the MyCast Node server (npm start)? It is used automatically.
//   - Anywhere else (Netlify, GitHub Pages, ...): the free public PeerJS server, no setup.
//
// Optional:
//   signal: 'peerjs' | 'local'   force one of the above
//   peerjs: { host: 'peer.example.com', port: 443, path: '/', key: 'peerjs', secure: true }
//                                use your own PeerJS server (https://github.com/peers/peerjs-server)
//   firebase: { apiKey, authDomain, databaseURL, projectId, appId }
//                                use your own Firebase Realtime Database instead (most reliable;
//                                see docs/hosting.md). These values are not secret.
window.MYCAST_CONFIG = {
};
