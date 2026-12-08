// Plain script that runs before the app. If the app never starts (an old browser, a blocked
// script or a lost connection), replace the "Loading…" line with something people can act on.
(function () {
  var app = document.getElementById('app');

  function stillLoading() { return document.getElementById('loading'); }

  function show(title, text) {
    if (!stillLoading()) return;
    var h1 = document.createElement('h1');
    h1.textContent = title;
    var p = document.createElement('p');
    p.textContent = text;
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'primary';
    button.textContent = 'Try again';
    button.addEventListener('click', function () { location.reload(); });
    while (app.firstChild) app.removeChild(app.firstChild);
    app.appendChild(h1);
    app.appendChild(p);
    app.appendChild(button);
  }

  // A script that can't run at all (for example a very old phone browser) shows up here.
  window.addEventListener('error', function (event) {
    if (event && event.filename && event.filename.indexOf('/js/') < 0) return;
    show('This browser can’t open the survey', 'Please update your browser, or open the link in Chrome or Safari.');
  });

  setTimeout(function () {
    var line = stillLoading();
    if (line) line.textContent = 'Loading… this can take a few seconds.';
  }, 4000);

  setTimeout(function () {
    show('This is taking too long', 'Check your connection and try again. If it keeps happening, open the link in a different browser.');
  }, 30000);
})();
