// MyCast settings.
//
// Cloud mode: paste your Firebase web app config here (see README, "Host it free on Firebase").
// It is used only to pair the phone and the TV; videos go directly over your Wi-Fi.
// These values are not secret: every Firebase web app ships them to the browser.
//
// Local mode: leave firebase as null. Pairing then goes through the MyCast Node server
// (npm start) that serves these pages. Good for testing on one computer.
window.MYCAST_CONFIG = {
  firebase: null
  // firebase: {
  //   apiKey: "…",
  //   authDomain: "your-project.firebaseapp.com",
  //   databaseURL: "https://your-project-default-rtdb.firebaseio.com",
  //   projectId: "your-project",
  //   appId: "…"
  // }
};
