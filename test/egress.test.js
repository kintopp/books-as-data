// The egress allow-list (src/lib/egress.js), as fetchWithRetry enforces it.
//
// How it could fail:
// - a request to an unlisted host goes out, or is retried after the refusal
// - a redirect from a library host to an unlisted one is followed
// - an outside service redirects to another host and it is followed
// - an outside service receives the caller's IP
// - the outside list can be changed at run time
// - a redirect between two library origins carries the bearer token along

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fetchWithRetry } from '../src/lib/http.js';
import { egressRefusal, OUTSIDE_ORIGINS } from '../src/lib/egress.js';
import { forwardedFor, runAsCaller } from '../src/lib/caller.js';
import { GRAPHQL_ENDPOINT } from '../src/config.js';
import { installFetchStub } from './stub-backend.js';

const get = (url) => fetchWithRetry(url, {
  service: 'test', makeError: (msg) => new Error(msg), onOk: (res) => res.text(),
});
const lib = (path) => new URL(path, GRAPHQL_ENDPOINT).href;

test('a request to an unlisted host is refused before any fetch, and not retried', async () => {
  const stub = installFetchStub(() => ({ status: 200, contentType: 'text/plain', body: 'ok' }));
  try {
    for (const url of ['https://example.org/manifest.json', 'http://books-as-data.ch/query/graphql', 'not a url', 'file:///etc/passwd']) {
      await assert.rejects(get(url), /Refused/, url);
    }
    assert.equal(stub.calls.length, 0);
  } finally {
    stub.restore();
  }
});

test('a redirect from a library host to an unlisted one is refused', async () => {
  const stub = installFetchStub((url) => (String(url) === lib('/r/1')
    ? { status: 302, location: 'https://example.org/elsewhere' }
    : { status: 200, contentType: 'text/plain', body: 'ok' }));
  try {
    await assert.rejects(runAsCaller('203.0.113.7', () => get(lib('/r/1'))), /Refused: https:\/\/example\.org/);
    assert.deepEqual(stub.calls.map((c) => c.url), [lib('/r/1')], 'neither followed nor retried');
  } finally {
    stub.restore();
  }
});

// The outside list is empty, so these rules are tested on the pure check with a stand-in list.
test('an outside service may redirect only within its own origin, and never receives the caller\'s IP', async () => {
  const outside = 'https://outside.example';
  const opts = { isOutside: (o) => o === outside };
  assert.equal(egressRefusal(`${outside}/a`, undefined, opts), null);
  assert.equal(egressRefusal(`${outside}/b`, `${outside}/a`, opts), null);
  assert.match(egressRefusal(lib('/x'), `${outside}/a`, opts), /redirected to another host/);
  assert.match(egressRefusal('https://other.example/', `${outside}/a`, opts), /redirected to another host/);
  assert.equal(egressRefusal(`${outside}/a`, lib('/x'), opts), null, 'a library host may hand over to a listed service');
  await runAsCaller('203.0.113.7', () => assert.equal(forwardedFor(`${outside}/a`), undefined));
});

test('the outside list cannot be changed at run time', () => {
  assert.ok(Object.isFrozen(OUTSIDE_ORIGINS));
  assert.throws(() => OUTSIDE_ORIGINS.push({ name: 'x', origin: 'https://example.org' }), TypeError);
  for (const entry of OUTSIDE_ORIGINS) {
    assert.ok(Object.isFrozen(entry), entry.name);
    assert.equal(new URL(entry.origin).origin, entry.origin, `${entry.name}: an origin, not a URL`);
  }
  assert.notEqual(egressRefusal('https://example.org/'), null);
});

// Two library origins exist only under an endpoint override, read at module load,
// so this runs in a child process with its own environment.
test('a redirect to another library origin drops the bearer token, as fetch would', async () => {
  const here = (path) => JSON.stringify(new URL(path, import.meta.url).href);
  const script = `
    const { installFetchStub } = await import(${here('./stub-backend.js')});
    const stub = installFetchStub((url) => (String(url).startsWith('https://books-as-data.test/')
      ? { status: 302, location: 'https://media.test/iiif/3/x.jp2' }
      : { status: 200, contentType: 'text/plain', body: 'ok' }));
    const { fetchWithRetry } = await import(${here('../src/lib/http.js')});
    const { authHeaders } = await import(${here('../src/lib/auth.js')});
    await fetchWithRetry('https://books-as-data.test/query/graphql', {
      service: 't', makeError: (m) => new Error(m), onOk: (r) => r.text(), fetchOptions: { headers: authHeaders() },
    });
    console.log(JSON.stringify(stub.calls.map((c) => ({
      url: c.url, auth: Object.keys(c.headers).some((k) => /^authorization$/i.test(k)),
    }))));`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], {
    env: {
      ...process.env,
      SGBR_ACCESS_TOKEN: 'secret-token',
      SGBR_GRAPHQL_ENDPOINT: 'https://books-as-data.test/query/graphql',
      SGBR_IMAGE_ENDPOINT: 'https://media.test/iiif/3',
    },
  });
  assert.deepEqual(JSON.parse(stdout), [
    { url: 'https://books-as-data.test/query/graphql', auth: true },
    { url: 'https://media.test/iiif/3/x.jp2', auth: false },
  ]);
});
