// MyCast shared code for the phone and TV pages (plain ES2018, no build step).
//
// 1. Signaling: a tiny "mailbox" used only to introduce the phone and the TV.
//    Cloud mode uses Firebase Realtime Database. Local mode uses the MyCast Node server.
// 2. Peer: one WebRTC connection with two data channels:
//    "ctrl" (JSON commands) and "data" (binary video chunks, phone -> TV).
//    Once connected, everything goes directly between the devices over Wi-Fi.
(function () {
  'use strict';

  var FIREBASE_VERSION = '10.14.1';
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

  function mode() {
    return window.MYCAST_CONFIG && window.MYCAST_CONFIG.firebase ? 'cloud' : 'local';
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

  function connectSignal(opts) {
    var cfg = window.MYCAST_CONFIG && window.MYCAST_CONFIG.firebase;
    return cfg ? firebaseSignal(cfg, opts) : localSignal(opts);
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
    mode: mode,
    loadScript: loadScript,
    randomId: randomId,
    randomCode: randomCode,
    fileKey: fileKey,
    connectSignal: connectSignal,
    createPeer: createPeer
  };
})();
