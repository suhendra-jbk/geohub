// Applies the saved theme and the organization's accent color before first paint (no flash). Kept as an external
// file because the Content-Security-Policy forbids inline scripts.
(function () {
  // Inside another site a browser can refuse storage, and then even reading `localStorage` throws.
  // Pages keep working with a store that lasts as long as the page.
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    try {
      window[name].getItem('');
    } catch (e) {
      var kept = new Map();
      Object.defineProperty(window, name, {
        value: {
          getItem: function (k) { return kept.has(String(k)) ? kept.get(String(k)) : null; },
          setItem: function (k, v) { kept.set(String(k), String(v)); },
          removeItem: function (k) { kept.delete(String(k)); },
          clear: function () { kept.clear(); },
          key: function (i) { return Array.from(kept.keys())[i] || null; },
          get length() { return kept.size; }
        }
      });
    }
  });
  try {
    var m = localStorage.getItem('geohub_theme') || 'system';
    var dark = m === 'dark' || (m === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  } catch (e) {
    document.documentElement.dataset.theme = 'light';
  }
  try {
    var b = JSON.parse(localStorage.getItem('geohub.branding') || '{}');
    document.documentElement.dataset.accent = b.accent || 'emerald';
  } catch (e) {}
})();
