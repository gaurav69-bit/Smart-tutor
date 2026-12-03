// Platform helpers can shadow Express's query getter with internal rewrite data.
// Let Express parse the cleaned URL, including duplicate-parameter validation.
export function normalizeVercelRequest(req) {
  const url = new URL(req.url, 'http://localhost');
  const path = url.searchParams.get('__route');
  if (path !== null) {
    url.searchParams.delete('__route');
    const query = url.searchParams.toString();
    req.url = '/api/' + path.replace(/^\/+/, '') + (query ? '?' + query : '');
  }
  if (Object.hasOwn(req, 'query')) delete req.query;
}
