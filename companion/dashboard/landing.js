// Hermes login only accepts non-API landing paths. No caller-controlled redirects.
;(() => {
  const state = new URLSearchParams(location.search).get('clipspan')
  if (location.pathname === '/' && /^[A-Za-z0-9_-]{43}$/.test(state || ''))
    location.replace('/api/plugins/clipspan/consent/' + state)
})()
