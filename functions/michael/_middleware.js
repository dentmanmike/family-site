// Scoped to /michael and its descendants; other family-site routes are unchanged.
export function onRequest() {
  return new Response('This page is no longer available.\n', {
    status: 410,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
