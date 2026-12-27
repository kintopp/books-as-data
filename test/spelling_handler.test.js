// sgbr_spelling_variants as a client reaches it: the handler and the schema. The
// pipeline itself is tested in spelling.test.js.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerSpellingVariantsTool } from '../src/tools/spelling_variants.js';
import { spellingOutputSchema } from '../src/tools/spelling-schema.js';
import { installFetchStub, makeRouter, searchPayload, facetPayload, startStubServer } from './stub-backend.js';
import { captureHandler, assertWireValid, withClient, runCli, jsonlRows, setEnv } from './helpers.js';

const spelling = captureHandler(registerSpellingVariantsTool);
// Hyphenated, so that no test here looks a word up in the outside dictionaries.
const ARGS = { term: 'Weh-Mutter', used_forms: [], candidates: ['Wehmutter'], scope: 'all', year_from: 1700, year_to: 1900, max_forms: 15 };
const router = makeRouter({
  graphql: {
    Search: ({ query }) => ({ search: searchPayload([], { totalCount: 40 * query.split('|').length }) }),
    FacetFilter: { facetFiltered: facetPayload('language', [['Deutsch', 40]]) },
  },
});

// Runs fn with SGBR_LOG=1 and returns the logged lines, parsed.
async function logged(fn) {
  const restore = setEnv('SGBR_LOG', '1');
  const saved = console.error;
  const lines = [];
  console.error = (l) => lines.push(JSON.parse(l));
  try { await fn(); } finally { console.error = saved; restore(); }
  return lines;
}

let stub;
afterEach(() => { stub?.restore(); stub = undefined; });

test('a call answers in both channels, reports progress, and refuses a reversed year range unsent', async () => {
  stub = installFetchStub(router);
  const progress = [];
  const ctx = { mcpReq: { _meta: { progressToken: 'p' }, notify: async (n) => { progress.push(n.params.progress); } } };
  const res = await spelling(ARGS, ctx);
  assert.notEqual(res.isError, true, res.content[0].text);
  assertWireValid(spellingOutputSchema, res.structuredContent);
  assert.match(res.content[0].text, /^Spelling variants of "Weh-Mutter" beyond the base search/);
  assert.equal(progress.at(-1), 4);

  stub.calls.length = 0;
  const bad = await spelling({ ...ARGS, year_from: 1900, year_to: 1800 }, { mcpReq: {} });
  assert.equal(bad.isError, true);
  assert.equal(stub.calls.length, 0);
});

test('the log line sums up the result, and a failed call has no summary', async () => {
  stub = installFetchStub(router);
  const [line, failed] = await logged(async () => {
    await spelling(ARGS, { mcpReq: {} });
    await spelling({ ...ARGS, year_from: 1900, year_to: 1800 }, { mcpReq: {} });
  });
  assert.deepEqual(line.result.forms.find((f) => f.form === 'Wehmutter'), {
    form: 'Wehmutter', origin: 'model', added: 40, share: 1, outcome: 'check', flags: ['not_rule_derived'],
  });
  assert.equal(line.result.incomplete, false);
  assert.equal(line.result.first_search, '"Weh Mutter"');
  assert.deepEqual(line.result.sources, { idiotikon: 'skipped', adelung: 'skipped', campe: 'skipped' });
  assert.equal(failed.ok, false);
  assert.ok(!Object.hasOwn(failed, 'result'));
});

test('the schema refuses operators, over-long lists and unknown scopes', async () => {
  await withClient('spelling-schema', async (client) => {
    const forms = (n) => Array.from({ length: n }, (_, i) => `Wort${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${'abcdefg'[i / 26 | 0]}`);
    for (const args of [
      { term: '-Heirat' }, { term: 'Heirat*' }, { term: 'a' }, { term: 'x'.repeat(41) },
      { term: 'Heirat', candidates: forms(11) }, { term: 'Heirat', used_forms: forms(161) },
      { term: 'Heirat', scope: 'identifier' }, { term: 'Heirat', max_forms: 26 }, { term: 'casa', word_language: 'es' }, { term: 'Heirat', sources: ['x'] },
    ]) {
      const res = await client.callTool({ name: 'sgbr_spelling_variants', arguments: args });
      assert.equal(res.isError, true, JSON.stringify(args));
      assert.match(res.content[0].text, /validation|invalid/i, JSON.stringify(args));
    }
  });
});

// The dictionary hosts are fixed in code, so the stub server cannot stand in for them:
// this replaces them inside the CLI's child process.
const FAKE_DICTIONARIES = `const real = globalThis.fetch;
globalThis.fetch = (url, init) => {
  const u = String(url);
  if (u.startsWith('https://digital.idiotikon.ch/')) return Promise.resolve(new Response('', { status: 503 }));
  if (u.startsWith('https://api.woerterbuchnetz.de/')) return Promise.resolve(Response.json({ result_set:
    ['Tartuffel', 'Wurzel', ...Array.from('abcdefghijkl', (c) => 'Kartoffe' + c)].map((lemma) => ({ lemma })) }));
  if (!u.startsWith('http://127.0.0.1')) throw new Error('unexpected request to ' + u);
  return real(url, init);
};`;

test('the CLI prints a row per form and says on stderr what the rows leave out', async () => {
  const backend = await startStubServer(router);
  try {
    const env = { ...backend.env, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(FAKE_DICTIONARIES)}` };
    const r = await runCli(['spell', 'Kartoffel', '--used_forms', 'Cartoffel', '--used_forms', 'Erdapfel'], { env });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(jsonlRows(r.stdout).some((row) => row.form === 'Kartoffea'), r.stdout);
    assert.match(r.stderr, /suggested query: Kartoffel\|Cartoffel\|Erdapfel/);
    assert.match(r.stderr, /\d+ new form\(s\) add [1-9]\d* record/);
    assert.match(r.stderr, /other dictionary words, not counted: Wurzel/);
    assert.match(r.stderr, /form\(s\) left out by limits: .*--candidates/);
    assert.match(r.stderr, /dictionary not reached: idiotikon/);
    assert.match(r.stderr, /outside dictionary services asked: idiotikon, adelung, campe \(only the word "Kartoffel" was sent\)/);
  } finally { await backend.close(); }
});

test('the CLI names the forms that the suggested query had no room for', async () => {
  const backend = await startStubServer(router);
  try {
    const used = Array.from({ length: 40 }, (_, i) => `wort${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${'ab'[i / 26 | 0]}`.padEnd(40, 'x'));
    const r = await runCli(['spell', 'éblouissement', '--word_language', 'fr', ...used.flatMap((w) => ['--used_forms', w])], { env: backend.env });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /form\(s\) had no room in the suggested query: .* — search them in a second query, OR-ed/);
  } finally { await backend.close(); }
});

test('the CLI says that a two-word term skipped the dictionaries, and which limit can be raised', async () => {
  const backend = await startStubServer(router);
  try {
    const spell = (...flags) => runCli(['spell', ...flags], { env: backend.env });
    const [capped, uncapped] = await Promise.all([
      spell('Kaiser-Zeit', '--max', '1'), spell('Heirats-Gut'),
    ]);
    assert.equal(capped.code, 0, capped.stderr);
    assert.match(capped.stderr, /dictionaries not consulted: they take a single word only/);
    assert.doesNotMatch(capped.stderr, /services asked/);
    assert.match(capped.stderr, /form\(s\) left out by limits: .* — not counted; pass them back as --candidates, up to 10 per call/);
    assert.match(capped.stderr, /form\(s\) left out by limits: .* — raise --max, up to 25/);
    assert.equal(uncapped.code, 0, uncapped.stderr);
    assert.doesNotMatch(uncapped.stderr, /raise --max|--candidates/);
  } finally { await backend.close(); }
});
