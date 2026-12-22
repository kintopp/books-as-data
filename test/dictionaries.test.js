// The outside dictionary client. Replies are cached for a day per process, so each
// test looks up its own word.
//
// How it could fail:
// - a service gets a token, the caller's IP, or a badly encoded word
// - an oversized or malformed reply passes for "no entries"
// - a link to another host reaches the user

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fetchDictionaryEntries } from '../src/dictionaries/client.js';
import { runAsCaller } from '../src/lib/caller.js';
import { SPELLING_SOURCE_MAX_BYTES } from '../src/config.js';
import { installFetchStub } from './stub-backend.js';
import { setEnv } from './helpers.js';

let stub;
afterEach(() => { stub?.restore(); stub = undefined; });

const ALL = ['idiotikon', 'adelung', 'campe'];
const answer = (body, status = 200) => {
  stub = installFetchStub(() => ({
    status, contentType: 'application/json', body: typeof body === 'string' ? body : JSON.stringify(body),
  }));
  return stub.calls;
};

test('the Idiotikon is asked for the word as given, and answers with lemma and link', async () => {
  const calls = answer([
    { lemmaID: 148826, lemmaText: 'Lau(w)ene(n)', lemmaSimple: 'Lauwenen', url: 'https://digital.idiotikon.ch/p/lem/148826' },
    { lemmaID: 2, lemmaSimple: null, url: 'https://digital.idiotikon.ch/p/lem/2' },
  ]);
  assert.deepEqual(await fetchDictionaryEntries('idiotikon', 'Lawine'), [
    { lemma: 'Lauwenen', url: 'https://digital.idiotikon.ch/p/lem/148826' },
  ]);
  assert.deepEqual(calls.map((c) => c.url), ['https://digital.idiotikon.ch/api/lemmalist?query=Lawine']);
});

test('Adelung and Campe are asked for the lower-case word', async () => {
  const link = 'https://woerterbuchnetz.de/?sigle=Adelung&lemid=L01716&textid=2341731';
  const calls = answer({ result_set: [{ sigle: 'Adelung', lemma: 'L&#x00f6;we', wbnetzlink: link }] });
  for (const source of ['adelung', 'campe']) {
    assert.deepEqual(await fetchDictionaryEntries(source, 'Lawine'), [{ lemma: 'L&#x00f6;we', url: link }]);
  }
  assert.deepEqual(calls.map((c) => c.url), [
    'https://api.woerterbuchnetz.de/open-api/dictionaries/Adelung/fulltext/lawine',
    'https://api.woerterbuchnetz.de/open-api/dictionaries/Campe/fulltext/lawine',
  ]);
});

test('an umlaut is percent-encoded', async () => {
  const calls = answer({ result_set: [] });
  await fetchDictionaryEntries('campe', 'Übel');
  assert.ok(calls[0].url.endsWith('/fulltext/%C3%BCbel'), calls[0].url);
});

test('neither service receives the token or the caller\'s IP', async () => {
  const calls = answer('[]');
  const restore = setEnv('SGBR_ACCESS_TOKEN', 'secret-token');
  try {
    await runAsCaller('203.0.113.7', () => Promise.allSettled(ALL.map((s) => fetchDictionaryEntries(s, 'Egress'))));
  } finally { restore(); }
  assert.equal(calls.length, 3);
  for (const { headers, url } of calls) {
    assert.deepEqual(Object.keys(headers).filter((k) => /^(authorization|x-forwarded-for)$/i.test(k)), [], url);
    assert.ok(!JSON.stringify(headers).includes('secret-token'));
  }
});

test('a malformed, oversized or failed reply rejects, is not retried and is not cached', async () => {
  const bad = [
    ['<html>', 200, /unexpected answer/],
    [{ error: 'x' }, 200, /unexpected answer/],
    ['null', 200, /unexpected answer/],
    [' '.repeat(SPELLING_SOURCE_MAX_BYTES + 1), 200, /more than/],
    ['', 503, /HTTP 503/],
  ];
  for (const source of ALL) {
    for (const [body, status, message] of bad) {
      const calls = answer(body, status);
      await assert.rejects(fetchDictionaryEntries(source, 'Fehler'), message);
      assert.equal(calls.length, 1, 'one attempt, and no earlier failure answered from the cache');
      stub.restore();
    }
  }
});

test('only an https link to the dictionaries\' own pages is kept', async () => {
  const urls = [
    'https://example.org/p/lem/1', 'http://digital.idiotikon.ch/p/lem/1', 'javascript:alert(1)',
    'https://digital.idiotikon.ch.example.org/', 'not a url', 7, undefined,
  ];
  answer(urls.map((url) => ({ lemmaSimple: 'Wort', url })));
  const got = await fetchDictionaryEntries('idiotikon', 'Verweis');
  assert.deepEqual(got.map((e) => e.url), urls.map(() => null));
});

test('a repeat lookup is answered from the cache, whatever its case, and reports no request', async () => {
  const calls = answer([]);
  let sent = 0;
  const onRequest = () => { sent++; };
  await fetchDictionaryEntries('idiotikon', 'Speicher', { onRequest });
  await fetchDictionaryEntries('idiotikon', 'speicher', { onRequest });
  assert.equal(calls.length, 1);
  assert.equal(sent, 1);
});
