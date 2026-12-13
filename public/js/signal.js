// MyCast shared code for the phone and TV pages (plain ES2018, no build step).
//
// 1. Signaling: used only to introduce the phone and the TV. Three ways, picked by connectSignal():
//    - PeerJS (default on static hosts like Netlify): the free public PeerJS server, no setup.
//    - Firebase Realtime Database: when config.js has a firebase config.
//    - Local: the MyCast Node server (npm start), detected automatically.
// 2. Peer: one WebRTC connection with two data channels:
//    "ctrl" (JSON commands) and "data" (binary video chunks, phone -> TV).
//    Once connected, everything goes directly between the devices over Wi-Fi.
(function () {
  'use strict';

  var FIREBASE_VERSION = '10.14.1';
  var PEERJS_SRC = 'vendor/peerjs.min.js'; // PeerJS 1.5.4 (MIT); needs Chrome 80+
  var ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];

  // Video chunk size. Measured: 16 KB messages flow steadily over WebRTC, while 63 KB
  // messages made the transport stall for seconds at a time (each big message is split
  // into ~50 packets, and one lost packet holds up everything behind it).
  var CHUNK = 16 * 1024;

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.onload = function () { resolve(); };
      s.onerror = function () { s.remove(); reject(new Error('Could not load ' + src)); };
      document.head.appendChild(s);
    });
  }

  function randomId(len) {
    var chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    var a = new Uint8Array(len || 12);
    window.crypto.getRandomValues(a);
    var out = '';
    for (var i = 0; i < a.length; i++) out += chars[a[i] % chars.length];
    return out;
  }

  function randomCode() {
    var a = new Uint32Array(1);
    window.crypto.getRandomValues(a);
    return String(100000 + (a[0] % 900000));
  }

  // Stable id for a file, so the same video picked again is recognised (to resume).
  function fileKey(file) {
    var s = file.name + '|' + file.size + '|' + (file.lastModified || 0);
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
    }
    return ('0000000' + h1.toString(16)).slice(-8) + ('0000000' + h2.toString(16)).slice(-8) + file.size.toString(36);
  }


  // ---------- Signaling ----------
  // connect({ room, id, role, onMessage(msg, fromId), onState('online'|'offline'), clearInbox })
  // resolves to { send(toId, msg), close() }.

  function firebaseSignal(cfg, opts) {
    var base = 'https://www.gstatic.com/firebasejs/' + FIREBASE_VERSION + '/';
    return loadScript(base + 'firebase-app-compat.js')
      .then(function () { return loadScript(base + 'firebase-database-compat.js'); })
      .then(function () {
        var fb = window.firebase;
        if (!fb.apps.length) fb.initializeApp(cfg);
        var db = fb.database();
        var room = db.ref('rooms/' + opts.room);
        var inbox = room.child('inbox/' + opts.id);
        var ready = opts.clearInbox ? inbox.remove() : Promise.resolve();
        return ready.then(function () {
          inbox.on('child_added', function (snap) {
            var v = snap.val();
            snap.ref.remove();
            if (!v || typeof v.d !== 'string') return;
            var msg;
            try { msg = JSON.parse(v.d); } catch (e) { return; }
            opts.onMessage(msg, v.f);
          });
          db.ref('.info/connected').on('value', function (s) {
            opts.onState(s.val() ? 'online' : 'offline');
          });
          return {
            send: function (to, msg) {
              return room.child('inbox/' + to).push({
                f: opts.id, d: JSON.stringify(msg), t: fb.database.ServerValue.TIMESTAMP
              });
            },
            close: function () { inbox.off(); }
          };
        });
      });
  }

  // Local mode: the MyCast Node server relays between role=phone and role=tv sockets.
  // If the socket never opens, this site has no MyCast server behind it (for example a
  // static host like Netlify with firebase: null in config.js): report 'no-server'.
  function localSignal(opts) {
    var ws = null;
    var closed = false;
    var everOpened = false;
    var failures = 0;
    function open() {
      var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(proto + '//' + location.host + '/?role=' + opts.role);
      ws.onopen = function () { everOpened = true; failures = 0; opts.onState('online'); };
      ws.onmessage = function (e) {
        var m;
        try { m = JSON.parse(e.data); } catch (err) { return; }
        if (m && m.type === 'signal' && m.room === opts.room && m.to === opts.id) opts.onMessage(m.msg, m.from);
      };
      ws.onclose = function () {
        failures++;
        opts.onState(!everOpened && failures >= 3 ? 'no-server' : 'offline');
        if (!closed) setTimeout(open, 2000);
      };
      ws.onerror = function () {};
    }
    open();
    return Promise.resolve({
      send: function (to, msg) {
        if (ws && ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'signal', room: opts.room, from: opts.id, to: to, msg: msg }));
        }
      },
      close: function () { closed = true; if (ws) ws.close(); }
    });
  }

  // PeerJS mode. The public server only relays genuine PeerJS connection messages, so
  // instead of a mailbox we let PeerJS set up the WebRTC connection, then open our own two
  // channels ("ctrl" and "data") on it as pre-agreed (negotiated) channels. The rest of the
  // app sees the same channels as in the other modes.
  //
  // Phone: signal.dial({ onChannel, onState }) returns { pc, close }.
  // TV:    opts.onDial(phoneId, accept), where accept({ onChannel, onState }) does the same.
  function peerjsSignal(server, opts) {
    return loadScript(PEERJS_SRC).then(function () {
      if (typeof window.Peer !== 'function') throw new Error('PeerJS did not load (this browser may be too old)');
      var prefix = 'mycast-' + opts.room + '-';
      var tvId = prefix + 'tv';
      var closed = false;
      var peer = null;
      var timer = null;
      var takenSince = 0;

      // PeerJS closes a connection when its own pairing line has trouble, even though the phone and
      // TV no longer need that line. So a working connection ignores PeerJS: only we (close below)
      // or the connection itself failing can end it.
      function wrap(conn, h) {
        var pc = conn.peerConnection;
        var closeConn = conn.close.bind(conn);
        conn.close = function () {
          if (['connected', 'completed', 'disconnected'].indexOf(pc.iceConnectionState) === -1) closeConn();
        };
        h.onChannel(pc.createDataChannel('ctrl', { negotiated: true, id: 10 }));
        h.onChannel(pc.createDataChannel('data', { negotiated: true, id: 11 }));
        pc.addEventListener('iceconnectionstatechange', function () { h.onState(pc.iceConnectionState); });
        conn.on('close', function () { h.onState('closed'); });
        return {
          pc: pc,
          close: function () { try { closeConn(); } catch (e) {} try { pc.close(); } catch (e) {} }
        };
      }

      // Get the pairing line back. PeerJS can report one problem as several events, so there is
      // one timer, and what to do is decided when it fires.
      function recover(ms) {
        clearTimeout(timer);
        timer = setTimeout(function () {
          if (closed) return;
          if (peer.destroyed) start();
          else if (peer.disconnected) { try { peer.reconnect(); } catch (e) { peer.destroy(); start(); } }
          else if (!peer.open) recover(5000); // still trying
        }, ms);
      }

      function start() {
        // A phone adds a random suffix, so a quick page reload never collides with its old id.
        var myId = opts.role === 'tv' ? tvId : prefix + opts.id + '-' + randomId(4);
        var options = { config: { iceServers: ICE_SERVERS }, debug: 0 };
        if (server && typeof server === 'object') Object.keys(server).forEach(function (k) { options[k] = server[k]; });
        var p = peer = new window.Peer(myId, options);
        p.on('open', function () { if (p === peer) { takenSince = 0; opts.onState('online'); } });
        p.on('disconnected', function () {
          if (p !== peer || closed) return;
          opts.onState('offline');
          recover(takenSince ? 5000 : 2000);
        });
        p.on('error', function (err) {
          if (p !== peer || closed) return;
          var type = err && err.type;
          // About one phone-TV connection, not our line to the server.
          if (type === 'peer-unavailable') { if (opts.onMissing) opts.onMissing(); return; }
          if (type === 'webrtc') return;
          if (type === 'unavailable-id') {
            // Our id is still registered: an old tab, or the server has not noticed a reload or a
            // dropped line yet (up to a minute). If it lasts, another TV is using this code. Never
            // change the code while a phone is connected: it could not find this TV again.
            if (!takenSince) takenSince = Date.now();
            if (opts.role === 'tv' && Date.now() - takenSince > 90000 && opts.onIdTaken && !(opts.inUse && opts.inUse())) {
              closed = true;
              clearTimeout(timer);
              p.destroy();
              opts.onIdTaken();
              return;
            }
          }
          opts.onState('offline');
          recover(type === 'unavailable-id' ? 5000 : 3000);
        });
        p.on('connection', function (conn) {
          var phone = conn.metadata && conn.metadata.phone;
          if (opts.role !== 'tv' || !opts.onDial || typeof phone !== 'string' || conn.peer.indexOf(prefix + phone) !== 0) {
            conn.close();
            return;
          }
          opts.onDial(phone, function (h) { return wrap(conn, h); });
        });
      }

      start();
      return {
        direct: true,
        dial: function (h) {
          // PeerJS loses a call made before its line is open. onState('online') tells us when to dial.
          var conn = peer && peer.open && peer.connect(tvId, {
            label: 'mycast', serialization: 'raw', reliable: true, metadata: { phone: opts.id }
          });
          if (!conn) throw new Error('not connected to the pairing server');
          return wrap(conn, h);
        },
        send: function () {},
        close: function () { closed = true; clearTimeout(timer); if (peer) peer.destroy(); }
      };
    });
  }

  // Is this page served by the MyCast Node server? (Static hosts answer 404.)
  function hasLocalServer() {
    if (!window.fetch) return Promise.resolve(false);
    return fetch('api/info', { cache: 'no-store' }).then(function (r) {
      return r.ok && /json/.test(r.headers.get('content-type') || '');
    }).catch(function () { return false; });
  }

  // config.js: { firebase: {...} } uses Firebase; { signal: 'peerjs' | 'local' } forces a mode;
  // otherwise the local server is used when present, else PeerJS. { peerjs: { host, port,
  // path, key, secure } } points PeerJS at your own server instead of the public one.
  function connectSignal(opts) {
    var cfg = window.MYCAST_CONFIG || {};
    if (cfg.firebase) return firebaseSignal(cfg.firebase, opts);
    if (cfg.signal === 'local') return localSignal(opts);
    if (cfg.signal === 'peerjs') return peerjsSignal(cfg.peerjs, opts);
    return hasLocalServer().then(function (local) {
      return local ? localSignal(opts) : peerjsSignal(cfg.peerjs, opts);
    });
  }

  // ---------- Peer ----------
  // Non-trickle ICE: each side sends one message with its full description,
  // which suits the mailbox signaling. On a home network this takes about a second.
  function waitForIce(pc) {
    return new Promise(function (resolve) {
      if (pc.iceGatheringState === 'complete') return resolve();
      var timer = setTimeout(done, 3000);
      function done() {
        clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', check);
        resolve();
      }
      function check() { if (pc.iceGatheringState === 'complete') done(); }
      pc.addEventListener('icegatheringstatechange', check);
    });
  }

  // createPeer({ onChannel(channel), onState(iceState) }) -> { pc, makeOffer(), acceptOffer(sdp), acceptAnswer(sdp), close() }
  function createPeer(opts) {
    var pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    pc.ondatachannel = function (e) { opts.onChannel(e.channel); };
    pc.oniceconnectionstatechange = function () { opts.onState(pc.iceConnectionState); };

    function local(desc) {
      return pc.setLocalDescription(desc)
        .then(function () { return waitForIce(pc); })
        .then(function () { return pc.localDescription.sdp; });
    }

    return {
      pc: pc,
      makeOffer: function () {
        var ctrl = pc.createDataChannel('ctrl');
        var data = pc.createDataChannel('data');
        opts.onChannel(ctrl);
        opts.onChannel(data);
        return pc.createOffer().then(local);
      },
      acceptOffer: function (sdp) {
        return pc.setRemoteDescription({ type: 'offer', sdp: sdp })
          .then(function () { return pc.createAnswer(); })
          .then(local);
      },
      acceptAnswer: function (sdp) {
        return pc.setRemoteDescription({ type: 'answer', sdp: sdp });
      },
      close: function () { try { pc.close(); } catch (e) {} }
    };
  }

  window.MyCast = {
    CHUNK: CHUNK,
    loadScript: loadScript,
    randomId: randomId,
    randomCode: randomCode,
    fileKey: fileKey,
    connectSignal: connectSignal,
    createPeer: createPeer
  };
})();
