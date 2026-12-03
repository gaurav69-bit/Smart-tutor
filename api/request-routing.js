// Platform helpers can shadow Express's query getter with internal rewrite data.
// Let Express parse the cleaned URL, including duplicate-parameter validation.
export function normalizeVercelRequest(req) {
  const url = new URL(req.url, 'http://localhost');
  const path = url.searchParams.get('__route');
  url.searchParams.delete('__route');
  // Vercel verifies this access parameter before invoking the application.
  // It must not become an application filter on protected/shared deployments.
  url.searchParams.delete('_vercel_share');
  const query = url.searchParams.toString();
  const pathname = path !== null ? '/api/' + path.replace(/^\/+/, '') : url.pathname;
  req.url = pathname + (query ? '?' + query : '');
  if (Object.hasOwn(req, 'query')) delete req.query;
  // A platform-populated parse cache can still contain rewrite-only fields
  // even when its raw URL matches. Force Express to parse the normalized URL.
  delete req._parsedUrl;
  delete req._parsedOriginalUrl;
}
