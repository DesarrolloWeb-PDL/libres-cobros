// Demo gallery config: same-origin API; the active institution comes from ?slug=.
(function () {
  var params = new URLSearchParams(window.location.search);
  window.LC_CONFIG = {
    apiBase: '',
    slug: params.get('slug') || 'club-zum-zum',
  };
})();
