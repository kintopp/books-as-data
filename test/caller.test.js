// The hosted caller's IP (src/lib/caller.js), as fetchWithRetry forwards it.
//
// How it could fail:
// - a request outside a hosted call (stdio, CLI) carries X-Forwarded-For
// - the IP goes to a host other than the library's endpoints (a record-supplied URL)
// - a library request inside a hosted call lacks it, or a retry drops it
// - a redirect off the library's hosts carries it (or the bearer token) along, or one within them drops it
// - a redirect it follows breaks what fetch would do: method and body on 307 and 303, a relative
//   Location, a redirect loop that never ends, a redirect to a scheme other than http(s)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchWithRetry } from '../src/lib/http.js';
import { callerIpFrom, runAsCaller } from '../src/lib/caller.js';
import { GRAPHQL_ENDPOINT, OCR_ENDPOINT_BASE } from '../src/config.js';
import { installFetchStub } from './stub-backend.js';

const get = (url) => fetchWithRetry(url, {
  service: 'test', makeError: (msg) => new Error(msg), onOk: (res) => res.text(),
});
const forwarded = (call) => call.headers['X-Forwarded-For'];

test('only library requests inside a hosted call carry the caller\'s IP', async () => {
  const stub = installFetchStub(() => ({ status: 200, contentType: 'text/plain', body: 'ok' }));
  try {
    await get(GRAPHQL_ENDPOINT);
    await runAsCaller('203.0.113.7', async () => {
      await get(GRAPHQL_ENDPOINT);
      await get(`${OCR_ENDPOINT_BASE}/gbooks/X_00000001.txt/item`);
      await get('https://example.org/manifest.json');
    });
    assert.deepEqual(stub.calls.map(forwarded), [undefined, '203.0.113.7', '203.0.113.7', undefined]);
  } finally {
    stub.restore();
  }
});

test('a retry after a backoff keeps the caller\'s IP', async () => {
  let n = 0;
  const stub = installFetchStub(() => (++n === 1
    ? { status: 503, contentType: 'text/plain', body: '' }
    : { status: 200, contentType: 'text/plain', body: 'ok' }));
  try {
    await runAsCaller('2001:db8::1', () => get(GRAPHQL_ENDPOINT));
    assert.deepEqual(stub.calls.map(forwarded), ['2001:db8::1', '2001:db8::1']);
  } finally {
    stub.restore();
  }
});

test('only a single well-formed X-Real-IP is taken as the caller', () => {
  assert.equal(callerIpFrom({ 'x-real-ip': ' 203.0.113.7 ' }), '203.0.113.7');
  assert.equal(callerIpFrom({ 'x-real-ip': '2001:db8::1' }), '2001:db8::1');
  for (const bad of [undefined, '', 'unknown', '203.0.113.7, 198.51.100.1', '203.0.113.7:443', ['203.0.113.7']]) {
    assert.equal(callerIpFrom({ 'x-real-ip': bad }), undefined, String(bad));
  }
  assert.equal(callerIpFrom({ 'x-forwarded-for': '203.0.113.7' }), undefined);
});

// A router answering `${GRAPHQL_ENDPOINT}/r/<n>` with one scripted redirect each, and 200 elsewhere.
function redirecting(hops) {
  return installFetchStub((url) => {
    const hop = hops[String(url)];
    return hop ? { status: hop[0], location: hop[1] } : { status: 200, contentType: 'text/plain', body: 'ok' };
  });
}
const post = (url, headers = {}) => fetchWithRetry(url, {
  service: 'test', makeError: (msg) => new Error(msg), onOk: (res) => res.text(),
  fetchOptions: { method: 'POST', body: '{"variables":{"q":1}}', headers: { 'Content-Type': 'application/json', ...headers } },
});
const lib = (path) => new URL(path, GRAPHQL_ENDPOINT).href;

test('a redirect keeps the caller\'s IP on the library\'s hosts and drops it, and the token, off them', async () => {
  const stub = redirecting({
    [lib('/r/1')]: [302, '/r/2'],
    [lib('/r/2')]: [307, 'https://example.org/elsewhere'],
  });
  try {
    await runAsCaller('203.0.113.7', () => post(lib('/r/1'), { Authorization: 'Bearer secret' }));
    assert.deepEqual(stub.calls.map((c) => c.url), [lib('/r/1'), lib('/r/2'), 'https://example.org/elsewhere']);
    assert.deepEqual(stub.calls.map(forwarded), ['203.0.113.7', '203.0.113.7', undefined]);
    assert.doesNotMatch(JSON.stringify(stub.calls[2]), /secret/);
  } finally {
    stub.restore();
  }
});

test('a followed redirect keeps a POST on 307 and turns it into a bare GET on 302 and 303', async () => {
  for (const [status, method] of [[307, 'POST'], [308, 'POST'], [302, 'GET'], [303, 'GET']]) {
    const stub = redirecting({ [lib('/r/1')]: [status, lib('/r/2')] });
    try {
      await runAsCaller('203.0.113.7', () => post(lib('/r/1')));
      const hop = stub.calls[1];
      assert.equal(hop.method, method, String(status));
      assert.equal(hop.variables !== undefined, method === 'POST', `${status}: body`);
      assert.equal(Object.keys(hop.headers).some((k) => /^content-type$/i.test(k)), method === 'POST', `${status}: Content-Type`);
    } finally {
      stub.restore();
    }
  }
});

test('a redirect loop fails after a bounded number of hops, and one off http(s) is refused', async () => {
  const stub = redirecting({ [lib('/r/1')]: [302, '/r/1'], [lib('/r/2')]: [302, 'data:text/plain,hi'] });
  try {
    await assert.rejects(runAsCaller('203.0.113.7', () => get(lib('/r/1'))));
    assert.ok(stub.calls.length <= 21, `${stub.calls.length} requests`);
    stub.calls.length = 0;
    await assert.rejects(runAsCaller('203.0.113.7', () => get(lib('/r/2'))));
    assert.deepEqual(stub.calls.map((c) => c.url), [lib('/r/2')]);
  } finally {
    stub.restore();
  }
});
