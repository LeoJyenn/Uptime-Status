// 验证预取去重与有效期内复用。
// Check prefetch deduplication and reuse within its lifetime.

import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';
import { prefetchSWRKey } from '../../frontend/src/components/status-page/useStatusPageData';

const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;
globalThis.window = { location: { search: '', origin: 'http://localhost' } };

afterEach(() => {
  globalThis.fetch = originalFetch;
});

after(() => {
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
});

test('prefetchSWRKey skips repeated requests within the ttl window', async () => {
  let calls = 0;
  const key = `/api/prefetch-test-${crypto.randomUUID()}`;

  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({ success: true });
  };

  assert.equal(await prefetchSWRKey(key, { ttlMs: 30_000 }), true);
  assert.equal(await prefetchSWRKey(key, { ttlMs: 30_000 }), false);
  assert.equal(calls, 1);
});

test('prefetchSWRKey skips duplicate in-flight requests', async () => {
  let releaseFetch;
  const key = `/api/prefetch-slow-${crypto.randomUUID()}`;

  globalThis.fetch = async () => {
    await new Promise(resolve => {
      releaseFetch = resolve;
    });

    return Response.json({ success: true });
  };

  const firstPrefetch = prefetchSWRKey(key, { ttlMs: 30_000 });

  assert.equal(await prefetchSWRKey(key, { ttlMs: 30_000 }), false);

  releaseFetch?.();
  assert.equal(await firstPrefetch, true);
});

import { fetchPublicConfig, publicConfigKey } from '../../frontend/src/config/api';
import { SWR_KEYS } from '../../frontend/src/components/status-page/useStatusPageData';
import { recentlyWarmed } from '../../frontend/src/api/public-warm';

test('public intent and mounted config share one network request', async () => {
  const key = publicConfigKey(crypto.randomUUID());
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({ pageId: 'target' });
  };
  const warm = prefetchSWRKey(key);
  const mounted = fetchPublicConfig(key);
  assert.equal((await mounted).pageId, 'target');
  assert.equal(await warm, true);
  assert.equal(calls, 1);
  assert.equal(recentlyWarmed(key), true);
  await fetchPublicConfig(key);
  assert.equal(calls, 2, 'manual refresh is not throttled');
});

test('failed prefetch does not mask a mounted error or consume the TTL', async () => {
  const key = publicConfigKey(crypto.randomUUID());
  let calls = 0;
  globalThis.fetch = async () => ++calls === 1
    ? Response.json({ success: false }, { status: 403 }) : Response.json({ success: true });
  const warm = prefetchSWRKey(key);
  await assert.rejects(fetchPublicConfig(key), error => error.status === 403);
  assert.equal(await warm, false);
  assert.equal(recentlyWarmed(key), false);
  assert.equal(await prefetchSWRKey(key), true);
  assert.equal(calls, 2);
});

test('intent keys use the target path, resolved page and preview scope', () => {
  const origin = 'https://status.invalid';
  const home = new URL('/', origin);
  const ai = new URL('/ai', origin);
  assert.equal(publicConfigKey(undefined, home), `${origin}/api/public/config`);
  assert.equal(publicConfigKey(undefined, ai), `${origin}/api/public/config?view=ai`);
  assert.equal(SWR_KEYS.AI('target', ai), `${origin}/api/public/ai/models?view=ai&pageId=target`);
  assert.equal(SWR_KEYS.MONITOR('a b', home), `${origin}/api/public/monitors?pageId=a+b`);
  for (const preview of ['monitor', 'agent', 'ai']) {
    const target = new URL(`/?preview=${preview}`, origin);
    assert.notEqual(publicConfigKey(undefined, target), publicConfigKey(undefined, home));
  }
});
