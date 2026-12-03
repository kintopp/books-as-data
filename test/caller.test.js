// The hosted caller's IP (src/lib/caller.js), as fetchWithRetry forwards it.
//
// How it could fail:
// - a request outside a hosted call (stdio, CLI) carries X-Forwarded-For
// - the IP goes to a host other than the library's endpoints (a record-supplied URL)
// - a library request inside a hosted call lacks it, or a retry drops it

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
