// Checks the web image's nginx rules against a running server:
//   node .github/scripts/check-web-server.mjs http://127.0.0.1:8080
//
// The server must serve these files (CI creates them as stubs):
//   index.html  main.dart.js (> 1 KB)  assets/FontManifest.json
//   canvas/index.html  canvas/assets/app-abc123.js
//
// Why it exists: Flutter's output file names carry no content hash. A long cache
// on them keeps everyone on the old version after a release, and nothing else in
// CI would notice.
import assert from 'node:assert/strict';

const base = (process.argv[2] ?? 'http://127.0.0.1:8080').replace(/\/$/, '');
const get = (path, headers = {}) => fetch(base + path, { headers, redirect: 'manual' });

const checks = {
  'app shell is revalidated and carries the security headers': async () => {
    const res = await get('/');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  },
  'browsers that kept the old one-year cache are told to drop it, once': async () => {
    const first = await get('/');
    assert.equal(first.headers.get('clear-site-data'), '"cache"');
    assert.match(first.headers.get('set-cookie') ?? '', /^oidea_cache=2;/);
    const again = await get('/', { cookie: 'oidea_cache=2' });
    assert.equal(again.headers.get('clear-site-data'), null);
    assert.equal(again.headers.get('set-cookie'), null);
    const asset = await get('/main.dart.js');
    assert.equal(asset.headers.get('clear-site-data'), null);
  },
  'files without a content hash are never cached blindly': async () => {
    for (const path of ['/main.dart.js', '/assets/FontManifest.json']) {
      const res = await get(path);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get('cache-control'), 'no-cache', path);
      const etag = res.headers.get('etag');
      assert.ok(etag, `${path} has an ETag`);
      const second = await get(path, { 'if-none-match': etag });
      assert.equal(second.status, 304, `${path} revalidates`);
      assert.equal(second.headers.get('cache-control'), 'no-cache', path);
    }
  },
  'hashed canvas files are cached for a year': async () => {
    const res = await get('/canvas/assets/app-abc123.js');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /max-age=31536000, immutable/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  },
  'a missing file is a 404, not the app shell, and is not cached': async () => {
    for (const path of ['/assets/nope.png', '/nope.js', '/canvas/assets/nope.js', '/canvas/fonts/nope.woff2']) {
      const res = await get(path);
      assert.equal(res.status, 404, path);
      assert.equal(res.headers.get('cache-control'), null, path);
    }
  },
  'app routes fall back to the app shell': async () => {
    const shell = await (await get('/')).text();
    for (const path of ['/chat/channel/abc?messageId=1', '/auth/callback', '/whiteboard/canvas/abc']) {
      const res = await get(path);
      assert.equal(res.status, 200, path);
      assert.equal(await res.text(), shell, path);
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer', path);
    }
  },
  'the canvas is its own page and may only be framed by us': async () => {
    const shell = await (await get('/')).text();
    for (const path of ['/canvas/', '/canvas/index.html']) {
      const res = await get(path);
      assert.equal(res.status, 200, path);
      assert.notEqual(await res.text(), shell, path);
      assert.equal(res.headers.get('cache-control'), 'no-cache', path);
      assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN', path);
    }
  },
  'the app bundle is compressed': async () => {
    const res = await get('/main.dart.js', { 'accept-encoding': 'gzip' });
    assert.equal(res.headers.get('content-encoding'), 'gzip');
  },
};

let failed = 0;
for (const [name, run] of Object.entries(checks)) {
  try {
    await run();
    console.log(`ok    ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`FAIL  ${name}\n      ${err.message.split('\n').join('\n      ')}`);
  }
}
process.exit(failed ? 1 : 0);
