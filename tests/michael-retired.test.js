import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

const handlerUrl = new URL('../functions/michael/_middleware.js', import.meta.url);

test('retired business route returns Gone without serving the archived page', async () => {
  assert.equal(existsSync(new URL('../docs/michael/index.html', import.meta.url)), false,
    'Business content must no longer be present in the public output');
  assert.equal(existsSync(handlerUrl), true, 'A scoped removal handler must exist');
  const { onRequest } = await import(handlerUrl);
  for (const method of ['GET', 'HEAD', 'POST']) {
    for (const path of ['/michael', '/michael/', '/michael/index.html', '/michael/anything']) {
      const response = await onRequest({ request: new Request(`https://example.com${path}`, { method }),
        next() { assert.fail('The retired route must not fall through to public assets'); } });
      assert.equal(response.status, 410);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive');
      assert.equal(response.headers.get('Content-Type'), 'text/plain; charset=utf-8');
      assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
      assert.equal(await response.text(), 'This page is no longer available.\n');
    }
  }
});
