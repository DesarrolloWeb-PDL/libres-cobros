// Demo gallery config: same-origin API; the active institution comes from ?slug=.
// With no ?slug= the demo renders the empty state (design preview only).
(function () {
  var params = new URLSearchParams(window.location.search);
  window.LC_CONFIG = {
    apiBase: '',
    slug: params.get('slug') || '',
  };
})();
