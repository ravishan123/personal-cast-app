// Opening animation for the phone and TV pages: the large MyCast logo draws itself, then
// fades into the page. Pairing starts behind it, so it never delays the connection.
// Styles are in assets/brand.css. A tap, click or key press skips it; so does window.endSplash().
(function () {
  'use strict';

  var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var SHOW_MS = calm ? 900 : 3000;
  var FADE_MS = 500; // same as the .splash transition
  var root = document.documentElement;

  var el = document.createElement('div');
  el.id = 'splash';
  el.className = 'splash';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML =
    '<i class="ring"></i><i class="ring r2"></i><i class="ring r3"></i>' +
    '<svg viewBox="0 0 120 120" fill="none" stroke-linecap="round" stroke-linejoin="round">' +
      '<path class="scr" pathLength="1" d="M28 22H92A16 16 0 0 1 108 38V74A16 16 0 0 1 92 90H28A16 16 0 0 1 12 74V38A16 16 0 0 1 28 22Z"/>' +
      '<path class="std" pathLength="1" d="M45 104H75"/>' +
      '<path class="a a3" d="M30 36A38 38 0 0 1 68 74"/>' +
      '<path class="a a2" d="M30 48A26 26 0 0 1 56 74"/>' +
      '<path class="a a1" d="M30 60A14 14 0 0 1 44 74"/>' +
      '<circle class="dot" cx="30" cy="74" r="5.5"/>' +
    '</svg>' +
    '<div class="splash-text"><div class="word">My<b>Cast</b></div><div class="tag">Cast to any screen</div></div>';

  var ended = false;
  function end() {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    document.removeEventListener('keydown', end);
    root.classList.remove('splashing'); // the page's own entrance animations start now
    el.classList.add('leaving');
    setTimeout(function () { el.remove(); }, calm ? 0 : FADE_MS);
  }

  root.classList.add('splashing');
  document.body.insertBefore(el, document.body.firstChild);
  var timer = setTimeout(end, SHOW_MS);
  el.addEventListener('click', end);
  document.addEventListener('keydown', end);
  window.endSplash = end;
})();
