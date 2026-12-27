// The spelling-variants pipeline against the stub backend. Counts are keyed by
// the exact query string, so a wrong exclusion query shows up as a zero.
//
// The pipeline's count cache lives for a day and is shared by every test in this
// process, so each test uses its own year_from. Dictionary replies are cached the
// same way, by word: a test that needs one uses a word of its own.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fitForms, runSpellingVariants } from '../src/lib/spelling.js';
import { spellingInputSchema, spellingOutputSchema } from '../src/tools/spelling-schema.js';
import { clearGraphqlCache, graphqlRequest } from '../src/graphql/client.js';
import { MAX_QUERY_LEN, SPELLING_DEADLINE_MS, SPELLING_SAMPLED_FORMS_MAX } from '../src/config.js';
import { SEARCH_QUERY } from '../src/graphql/operations.js';
import { buildSearchVariables } from '../src/search/compiler.js';
import { installFetchStub, makeRouter, record, searchPayload, facetPayload } from './stub-backend.js';
import { setEnv } from './helpers.js';

let stub;
afterEach(() => { stub?.restore(); stub = undefined; clearGraphqlCache(); });

const rec = (id, title, date, snippets) => ({
  ...record(id, { titleInfoMainTitle: [title], originInfoPublicationDate: [date] }),
  ...(snippets && { highlights: { 'mapping.fulltext': snippets } }),
});

const DICTIONARY_URL = /^https:\/\/(?:digital\.idiotikon\.ch\/api\/lemmalist\?query=|api\.woerterbuchnetz\.de\/open-api\/dictionaries\/(Adelung|Campe)\/fulltext\/)/;
const isDictionary = (c) => DICTIONARY_URL.test(c.url);

// `replies` maps a source to its headwords, or to an HTTP status to fail with.
function answerDictionary(url, replies) {
  const hit = DICTIONARY_URL.exec(url);
  if (!hit) return undefined;
  const source = hit[1]?.toLowerCase() ?? 'idiotikon';
  const reply = replies[source] ?? [];
  if (typeof reply === 'number') return { status: reply, contentType: 'text/plain', body: '' };
  const body = source === 'idiotikon'
    ? reply.map((w) => ({ lemmaSimple: w, url: `https://digital.idiotikon.ch/p/lem/${w}` }))
    : { result_set: reply.map((w) => ({ lemma: w, wbnetzlink: `https://woerterbuchnetz.de/?sigle=${source}&lemma=${w}` })) };
  return { status: 200, contentType: 'application/json', body: JSON.stringify(body) };
}

// An unlisted OR query is the count of all new forms together: larger than any
// baseline, so that the pipeline goes on.
const totalOf = (totals, query) => totals[query] ?? (query.includes('|') ? 1_000_000 : 0);

/**
 * @param {Record<string, number>} totals   query -> totalCount (default 0; an OR query, a large number)
 * @param {Record<string, Array>} langs     query -> [[language, count]] (default all German)
 * @param {(vars) => object|undefined} [hits]  answers a size > 0 search
 * @param {object} [dictionaries]  source -> headwords or a failing status (default no entries)
 */
function install({ totals = {}, langs = {}, hits = () => undefined, dictionaries = {} }) {
  const router = makeRouter({
    graphql: {
      Search: (vars) => {
        const total = totalOf(totals, vars.query);
        if (answerErrors(total)) return total;
        if (vars.size === 0) return { search: searchPayload([], { totalCount: total }) };
        const answer = hits(vars);
        if (answer?.errors) return answer;
        return { search: answer ?? searchPayload([], { totalCount: total }) };
      },
      FacetFilter: (vars) => ({
        facetFiltered: facetPayload('language', langs[vars.query] ?? [['Deutsch', totals[vars.query] ?? 0]]),
      }),
    },
  });
  stub = installFetchStub((url, init) => answerDictionary(String(url), dictionaries) ?? router(url, init));
  return stub.calls;
}

const answerErrors = (answer) => Boolean(answer?.errors);
const queriesOf = (calls) => calls.map((c) => c.variables?.query);
const byForm = (structured) => Object.fromEntries(structured.forms.map((f) => [f.form, f]));
const walkIds = (v, out = []) => {
  if (Array.isArray(v)) v.forEach((x) => walkIds(x, out));
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (k === 'id' && typeof x === 'string') out.push(x); else walkIds(x, out);
    }
  }
  return out;
};

async function run(args, year, opts) {
  const result = await runSpellingVariants(
    { used_forms: [], candidates: [], scope: 'all', max_forms: 15, year_to: 1900, ...args, year_from: year }, opts,
  );
  spellingOutputSchema.parse(result.structured);
  for (const id of walkIds(result.structured)) assert.ok(result.text.includes(id), `text carries ${id}`);
  return result;
}

// Heurat is a form that only a rule makes; Heirath, Heyrath and Heurath are in the word list too.
const HEIRAT = {
  totals: {
    Heirat: 7874,
    'Heirath -Heirat': 31760,
    'Heurat -Heirat': 5015,
    'Ehe -Heirat': 179706,
    'Tuer -Heirat': 400,
    'Hüroot -Heirat': 2,
    'Heirat|Heirath': 39634,
  },
  langs: {
    Heirat: [['Deutsch', 7600]],
    'Heirath -Heirat': [['Deutsch', 31123], ['Latein', 600]],
    'Heurat -Heirat': [['Deutsch', 4714]],
    'Ehe -Heirat': [['Deutsch', 170000]],
    'Tuer -Heirat': [['Französisch', 384], ['Deutsch', 16]],
  },
  hits: (vars) => {
    if (vars.query === 'Heurat') {
      return searchPayload([
        rec('id-heu-1', 'Heurat der Alten', '1810', ['der <em>Heurat</em> der Alten']),
        rec('id-heu-2', 'Zweiter Titel', '1811', ['noch eine <em>Heurat</em>']),
      ], { totalCount: 5015 });
    }
    if (vars.query === 'Hüroot -Heirat') {
      return searchPayload([rec('id-hue-1', 'Urseli', '[1883?]'), rec('id-hue-2', 'Ohne Treffer', '1890')], { totalCount: 2 });
    }
    if (vars.query === 'Hüroot') {
      return searchPayload([rec('id-hue-1', 'Urseli', '[1883?]', ['ne ungfehlige <em>Hüroot</em>'])], { totalCount: 5 });
    }
    return undefined;
  },
};

test('forms are counted against the exact term, never a stem', async () => {
  const calls = install(HEIRAT);
  await run({ term: 'Heirat' }, 1701);
  const queries = queriesOf(calls);
  assert.ok(queries.includes('Heirath -Heirat'));
  assert.ok(!queries.some((q) => q?.includes('*')), 'no request carries a wildcard');
});

test('a hyphenated candidate and a hyphenated term go out as phrases', async () => {
  let calls = install({ totals: { Wehmutter: 100, '"Weh Mutter" -Wehmutter': 12 } });
  const r = await run({ term: 'Wehmutter', candidates: ['Weh-Mutter'] }, 1702);
  assert.ok(queriesOf(calls).includes('"Weh Mutter" -Wehmutter'));
  assert.equal(byForm(r.structured)['Weh-Mutter'].records_added, 12);
  stub.restore();

  calls = install({ totals: { '"Weh Mutter"': 50, 'Wehmutter -"Weh Mutter"': 7 } });
  await run({ term: 'Weh-Mutter', candidates: ['Wehmutter'] }, 1703);
  assert.ok(queriesOf(calls).includes('Wehmutter -"Weh Mutter"'));
});

test('each form gets its outcome, flags and passages', async () => {
  install(HEIRAT);
  const { structured } = await run(
    { term: 'Heirat', candidates: ['Ehe', 'Tuer', 'Hüroot', 'Heyraht'] }, 1704,
  );
  const f = byForm(structured);

  assert.equal(f.Heirath.outcome, 'keep');
  assert.deepEqual(f.Heirath.flags, []);
  assert.deepEqual(f.Heirath.samples, []);
  assert.equal(f.Heirath.records_added, 31760);
  assert.equal(f.Heirath.language_share, 0.98);

  assert.equal(f.Heurat.outcome, 'check');
  assert.deepEqual(f.Heurat.flags, ['rule_can_change_word']);
  assert.deepEqual(f.Heurat.samples.map((s) => [s.id, s.rank, s.source]), [['id-heu-1', 1253, 'snippet'], ['id-heu-2', 1254, 'snippet']]);
  assert.equal(f.Heurat.samples[0].year, '1810');

  assert.deepEqual(f.Ehe.flags, ['not_rule_derived']);
  assert.equal(f.Ehe.records_added, 179706);

  assert.deepEqual(f.Tuer.flags, ['not_rule_derived', 'foreign_language']);
  assert.equal(f.Tuer.language_share, 0.04);

  assert.deepEqual(f['Hüroot'].flags, ['rare']);
  assert.deepEqual(f['Hüroot'].samples.map((s) => [s.id, s.rank, s.source, s.snippet]), [
    ['id-hue-1', 1, 'snippet', 'ne ungfehlige Hüroot'],
    ['id-hue-2', 2, 'title', 'Ohne Treffer'],
  ]);

  assert.deepEqual(structured.no_records, ['Heyraht']);
  assert.ok(!Object.hasOwn(f, 'Heyrat'), 'a rule form with no added record is dropped silently');
  assert.deepEqual(structured.baseline, { query: 'Heirat', records: 7874, language_share: 0.97 });
});

test('the suggested query holds the term and the keep forms only, and is counted as written', async () => {
  const calls = install(HEIRAT);
  const { structured } = await run({ term: 'Heirat', candidates: ['Ehe', 'Hüroot'] }, 1705);
  assert.equal(structured.suggested_query, 'Heirat|Heirath');
  assert.ok(queriesOf(calls).includes('Heirat|Heirath'));
  assert.deepEqual(structured.combined, { records: 39634, gain_pct: 403 });
});

test('with no keep form the baseline stands and no combined count is made', async () => {
  const calls = install({ totals: { Heirat: 100 } });
  const { structured, text } = await run({ term: 'Heirat' }, 1706);
  assert.equal(structured.suggested_query, 'Heirat');
  assert.deepEqual(structured.combined, { records: 100, gain_pct: 0 });
  const ored = queriesOf(calls).filter((q) => q?.includes('|'));
  assert.equal(ored.length, 1, 'only the count of all new forms together');
  assert.match(text, /Suggested query: Heirat \(the term alone; no form qualified as keep\)\./);
  assert.match(text, /Added \(keep\): none\./);
});

test('limits move forms to omitted_forms, with rule forms ahead of model forms', async () => {
  const names = Array.from({ length: 9 }, (_, i) => `Rarform${'abcdefghi'[i]}`);
  const rare = Object.fromEntries(names.map((n, i) => [`${n} -Heirat`, 9 - i]));
  install({ totals: { ...HEIRAT.totals, ...rare }, langs: HEIRAT.langs, hits: HEIRAT.hits });
  const { structured } = await run({
    term: 'Heirat', max_forms: 1, candidates: ['Ehe', ...names],
  }, 1707);
  const common = structured.forms.filter((x) => x.records_added >= 10);
  assert.deepEqual(common.map((x) => x.form), ['Heirath'], 'the rule form outranks the larger model form');
  const omitted = Object.fromEntries(structured.omitted_forms.map((o) => [o.form, o.records_added]));
  assert.equal(omitted.Ehe, 179706);
  assert.equal(omitted.Heurat, 5015);
  assert.equal(omitted.Rarformi, 1, 'the ninth rare form is left out');
  assert.equal(structured.forms.filter((x) => x.flags.includes('rare')).length, 8);
});

test('rule forms past the cap are listed uncounted and never requested', async () => {
  const calls = install({ totals: {} });
  const { structured } = await run({ term: 'Kreisarzneiteilmasse' }, 1708);
  const left = structured.omitted_forms.filter((o) => o.records_added === null);
  assert.equal(left.length, 6);
  assert.ok(left.every((o) => JSON.stringify(o.origin) === '["rule"]'));
  assert.ok(!queriesOf(calls).some((q) => q?.startsWith('Kreisartzneiteilmaße')));
});

test('a rule form past the cap that a used stem covers is not listed as uncounted', async () => {
  install({ totals: { 'Kaiserzeit|Caise*': 500 } });
  const { structured } = await run({ term: 'Kaiserzeit', used_forms: ['Caise*'] }, 1732);
  const left = structured.omitted_forms.map((o) => o.form);
  assert.ok(left.includes('Kayserzeut'), 'the cap is reached');
  assert.deepEqual(left.filter((f) => f.startsWith('Caise')), []);
});

test('a language filter narrows the counts and never the language measure or its denominator', async () => {
  const calls = install(HEIRAT);
  await run({ term: 'Heirat', language: ['Deutsch', 'Schweizerdeutsch'] }, 1709);
  const withFilter = (c) => JSON.stringify(c.variables.filters).includes('Schweizerdeutsch');
  const search = calls.filter((c) => c.variables?.size === 0);
  assert.ok(search.some((c) => c.variables.query === 'Heirath -Heirat' && withFilter(c)), 'the count is narrowed');
  assert.ok(search.some((c) => c.variables.query === 'Heirath -Heirat' && !withFilter(c)), 'the denominator is not');
  const facets = calls.filter((c) => c.variables?.facet);
  assert.ok(facets.length > 0);
  assert.ok(facets.every((c) => !withFilter(c)));
});

test('the German share is capped at 1 when a record carries two German values', async () => {
  install({
    totals: { Heirat: 100, 'Heirath -Heirat': 100 },
    langs: { 'Heirath -Heirat': [['Deutsch', 90], ['Schweizerdeutsch', 90]] },
  });
  const { structured } = await run({ term: 'Heirat' }, 1710);
  assert.equal(byForm(structured).Heirath.language_share, 1);
});

// A fetch wrapper that never answers one query but still honours an abort.
function hangOn(query) {
  const inner = globalThis.fetch;
  const state = { reached: false };
  globalThis.fetch = (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    if (body?.variables?.query !== query || body.variables.size !== 0) return inner(url, init);
    state.reached = true;
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const e = new Error('This operation was aborted'); e.name = 'AbortError'; reject(e);
      }, { once: true });
    });
  };
  return state;
}

test('a count that never answers fails its form at the deadline and leaves the rest measured', async (t) => {
  install(HEIRAT);
  const realFetch = stub.restore;
  const hung = hangOn('Heyrat -Heirat');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = run({ term: 'Heirat' }, 1711);
  while (!hung.reached) await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(SPELLING_DEADLINE_MS);
  }
  const { structured } = await pending;
  realFetch();
  const f = byForm(structured);
  assert.equal(f.Heyrat.records_added, null);
  assert.equal(f.Heyrat.samples, null);
  assert.deepEqual(f.Heyrat.flags, ['count_failed']);
  assert.equal(structured.incomplete, true);
  assert.equal(f.Heirath.records_added, 31760);
});

test('a caller cancel rejects the whole call', async () => {
  install(HEIRAT);
  const hung = hangOn('Heyrat -Heirat');
  const ac = new AbortController();
  const pending = runSpellingVariants(
    { term: 'Heirat', candidates: [], scope: 'all', max_forms: 15, year_from: 1712, year_to: 1900 }, { signal: ac.signal },
  );
  while (!hung.reached) await new Promise((r) => setImmediate(r));
  ac.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('a repeat call reuses counts and language measures but fetches passages again; a new token does not share them', async () => {
  const calls = install(HEIRAT);
  const isPassage = (c) => c.variables?.size > 0;
  const isCount = (c) => !isPassage(c) && !isDictionary(c);
  await run({ term: 'Heirat' }, 1713);
  const first = { counts: calls.filter(isCount).length, passages: calls.filter(isPassage).length };
  assert.ok(first.counts > 0 && first.passages > 0);

  calls.length = 0;
  await run({ term: 'Heirat' }, 1713);
  assert.equal(calls.filter(isCount).length, 0, 'counts and languages come from the cache');
  assert.equal(calls.filter(isDictionary).length, 0, 'so do the dictionary replies');
  assert.equal(calls.filter(isPassage).length, first.passages, 'passages are fetched again');

  calls.length = 0;
  const restore = setEnv('SGBR_ACCESS_TOKEN', 'token-a');
  try { await run({ term: 'Heirat' }, 1713); } finally { restore(); }
  assert.equal(calls.filter(isCount).length, first.counts, 'another identity counts afresh');
});

test('a passage search that fails leaves samples null and the result incomplete', async () => {
  install({
    ...HEIRAT,
    hits: (vars) => {
      if (vars.query === 'Heurat') return { errors: [{ message: 'boom' }] };
      return HEIRAT.hits(vars);
    },
  });
  const { structured } = await run({ term: 'Heirat' }, 1714);
  assert.equal(byForm(structured).Heurat.samples, null);
  assert.equal(structured.incomplete, true);
});

test('its requests stay out of the shared response cache', async () => {
  const calls = install(HEIRAT);
  await run({ term: 'Heirat' }, 1715);
  const before = calls.length;
  const vars = buildSearchVariables({ query: 'Heirat', scope: 'all', year_from: 1715, year_to: 1900, page: 1, pageSize: 0 });
  await graphqlRequest(SEARCH_QUERY, vars);
  assert.equal(calls.length, before + 1, 'the same request from another tool still reaches the backend');
});

const backendCalls = (calls) => calls.filter((c) => !isDictionary(c));
// Every dictionary test first shows that its word was really looked up.
const assertLookedUp = (calls) => assert.equal(calls.filter(isDictionary).length, 3, 'three dictionary requests');

test('only the term leaves for the dictionaries', async () => {
  const calls = install({ dictionaries: { adelung: ['Lauwine'] } });
  await run({ term: 'Lawine', used_forms: ['Schneesturz'], candidates: ['Lähne'] }, 1716);
  assertLookedUp(calls);
  assert.deepEqual(calls.filter(isDictionary).map((c) => c.url).toSorted(), [
    'https://api.woerterbuchnetz.de/open-api/dictionaries/Adelung/fulltext/lawine',
    'https://api.woerterbuchnetz.de/open-api/dictionaries/Campe/fulltext/lawine',
    'https://digital.idiotikon.ch/api/lemmalist?query=Lawine',
  ]);
});

test('gains are measured beyond the used forms, which are never checked again', async () => {
  const calls = install({
    totals: { 'Heirat|Heyrath|Heirath|"Ehe Bund"': 50_000, 'Heurat -Heirat -"Ehe Bund" -Heirath -Heyrath': 900 },
  });
  const { structured, text } = await run({
    term: 'Heirat', used_forms: ['Heyrath', 'Heirath', 'heirath', 'Heirat', 'Ehe-Bund'],
  }, 1717);
  assert.deepEqual(structured.applied.used_forms, ['Heyrath', 'Heirath', 'Ehe-Bund']);
  assert.equal(structured.baseline.query, 'Heirat|Heyrath|Heirath|"Ehe Bund"');
  assert.equal(structured.baseline.records, 50_000);
  const f = byForm(structured);
  assert.equal(f.Heurat.records_added, 900);
  assert.ok(!queriesOf(calls).some((q) => /^(Heirath|Heyrath|"Ehe Bund") /.test(q ?? '')), 'no used form is counted again');
  const exclusions = queriesOf(calls).filter((q) => q?.includes(' -'));
  assert.ok(exclusions.length > 0);
  assert.ok(exclusions.every((q) => q.endsWith(' -Heirat -"Ehe Bund" -Heirath -Heyrath')), exclusions.join('\n'));
  assert.ok(text.startsWith('Spelling variants of "Heirat" beyond the base search (Heirat|Heyrath|Heirath|"Ehe Bund"; 1717–1900, scope all): 50,000 records'));
});

test('a used form that is also a candidate leaves the base and is checked', async () => {
  install({ totals: { 'Heirat|Heirath': 39634, 'ehe -Heirat -Heirath': 1000 } });
  const { structured, text } = await run({ term: 'Heirat', used_forms: ['Heirath', 'Ehe'], candidates: ['ehe'] }, 1718);
  assert.deepEqual(structured.applied.used_forms, ['Heirath']);
  assert.equal(structured.baseline.query, 'Heirat|Heirath');
  assert.equal(byForm(structured).ehe.records_added, 1000);
  assert.match(text, /the search Heirat\|Heirath finds 39,634 records;/);
  assert.doesNotMatch(text, /first search/, 'the first search also held Ehe');
});

test('a used stem goes out bare', async () => {
  const calls = install({ totals: { 'Heirat|Heirat*': 900 } });
  await run({ term: 'Heirat', used_forms: ['Heirat*'] }, 1719);
  assert.ok(queriesOf(calls).includes('Heirat|Heirat*'));
  assert.ok(queriesOf(calls).includes('Heurat -Heirat -Heirat*'));
});

test('a form a used stem covers is not counted, and is reported as adding nothing', async () => {
  const calls = install({
    totals: { 'Lawnen|Lauw*': 800, 'Lahnen -Lawnen -Lauw*': 60 },
    dictionaries: { idiotikon: ['Lauwenen', 'Lahne'], campe: ['Lauwerk', 'Gebirge'] },
  });
  const { structured, text } = await run({
    term: 'Lawnen', used_forms: ['Lauw*'], candidates: ['Lauwinen', 'Schnee-Lauwe', 'Lahnen'],
  }, 1729);
  assertLookedUp(calls);
  assert.ok(!queriesOf(calls).some((q) => /Lauwinen|Lauwe/.test(q ?? '')), 'neither alone nor in the total');
  assert.equal(byForm(structured).Lahnen.records_added, 60);
  assert.deepEqual(structured.no_records.toSorted(), ['Lahne', 'Lauwenen', 'Lauwinen', 'Schnee-Lauwe']);
  assert.match(text, /Add no records: /);
  assert.deepEqual(structured.dictionary_words, ['Gebirge']);
  assert.equal(structured.sources[0].forms, 1, 'only Lahne goes beyond the first search');
});

test('when stems cover every form, the caller\'s own are reported and the rules\' are not', async () => {
  const calls = install({ totals: { 'Weizen|We*|Wa*': 500, 'Weizen|We*|Wa*|Wäzen': 500 } });
  const { structured } = await run({ term: 'Weizen', used_forms: ['We*', 'Wa*'], candidates: ['Wäzen', 'Wetzen'] }, 1731);
  assertLookedUp(calls);
  assert.ok(!queriesOf(calls).some((q) => /Wetzen/.test(q ?? '')));
  assert.deepEqual(structured.no_records.toSorted(), ['Wetzen', 'Wäzen']);
  assert.equal(structured.all_new.records_added, 0);
});

test('when the new forms add nothing together, the call stops after two backend requests', async () => {
  const all = { Kartoffel: 700 };
  const calls = install({ totals: all, dictionaries: { adelung: ['Tartuffel', 'Wurzel'] } });
  const router = globalThis.fetch;
  globalThis.fetch = (url, init) => { // the OR of every new form finds what the term alone finds
    const q = init?.body && JSON.parse(init.body).variables.query;
    if (q?.includes('|')) all[q] = 700;
    return router(url, init);
  };
  const reports = [];
  const { structured, text, stats } = await run({ term: 'Kartoffel', candidates: ['Grundbirne'] }, 1720, {
    report: (...a) => reports.push(a.slice(0, 2)),
  });
  assertLookedUp(calls);
  assert.equal(backendCalls(calls).length, 2);
  assert.deepEqual([stats.backend_calls, stats.source_calls], [2, 3]);
  assert.deepEqual(structured.forms, []);
  assert.deepEqual(structured.no_records, ['Grundbirne', 'Tartuffel'], 'rule-only forms are dropped silently');
  assert.equal(structured.all_new.records_added, 0);
  assert.ok(structured.all_new.forms > 2);
  assert.equal(structured.suggested_query, 'Kartoffel');
  assert.deepEqual(structured.combined, { records: 700, gain_pct: 0 });
  assert.deepEqual(structured.dictionary_words, ['Wurzel']);
  assert.equal(structured.incomplete, false);
  assert.deepEqual(reports, [[4, 4]]);
  assert.match(text, /New forms tried: \d+\. None adds a record beyond the base search\./);
  assert.match(text, /Other dictionary words \(not counted; pass a fitting one as a candidate\): Wurzel/);
});

test('with no new form at all, only the first search is counted', async () => {
  const calls = install({ totals: { Lob: 42 } });
  const { structured, text } = await run({ term: 'Lob' }, 1721);
  assert.deepEqual(backendCalls(calls).map((c) => c.variables.query), ['Lob']);
  assert.deepEqual(structured.all_new, { forms: 0, records_added: 0 });
  assert.deepEqual(structured.combined, { records: 42, gain_pct: 0 });
  assert.match(text, /New forms tried: none/);
});

test('a dictionary that fails costs its forms only, and the text says so', async () => {
  let calls = install({ totals: { 'Artzt -Arzt': 80 }, dictionaries: { idiotikon: 503, adelung: ['Aerzt'] } });
  let r = await run({ term: 'Arzt' }, 1722);
  assertLookedUp(calls);
  assert.deepEqual(r.structured.sources, [
    { name: 'idiotikon', status: 'failed', forms: 0 },
    { name: 'adelung', status: 'ok', forms: 1 },
    { name: 'campe', status: 'ok', forms: 0 },
  ]);
  assert.equal(r.structured.incomplete, false);
  assert.equal(byForm(r.structured).Artzt.outcome, 'keep');
  assert.match(r.text, /Dictionary not reached: idiotikon\./);
  assert.match(r.text, /Outside dictionary services asked: idiotikon, adelung, campe\. Only the word "Arzt" was sent to them\./);
  assert.match(r.text, /Tell the user that the word was looked up in these outside dictionaries\.$/);
  stub.restore();

  calls = install({ totals: { 'Hertz -Herz': 80 }, dictionaries: { idiotikon: 503, adelung: 503, campe: 503 } });
  r = await run({ term: 'Herz' }, 1723);
  assertLookedUp(calls);
  assert.ok(r.structured.sources.every((s) => s.status === 'failed'));
  assert.equal(byForm(r.structured).Hertz.records_added, 80);
  assert.match(r.text, /Dictionary not reached: idiotikon, adelung, campe\./);
});

test('dictionary words leave out what was searched or is being checked, and stop at 20', async () => {
  const others = Array.from({ length: 21 }, (_, i) => `Gebirge${String.fromCharCode(97 + i)}`);
  const calls = install({ dictionaries: { campe: ['Schneesturz', 'Schneelähne', ...others] } });
  const { structured } = await run({ term: 'Lauine', used_forms: ['schneesturz'], candidates: ['Schneelähne'] }, 1728);
  assertLookedUp(calls);
  assert.deepEqual(structured.dictionary_words, others.slice(0, 20));
});

test('a term that is not a single word skips the dictionaries', async () => {
  const calls = install({ totals: { '"Dampf Maschine"': 5 } });
  const { structured, text } = await run({ term: 'Dampf-Maschine' }, 1724);
  assert.equal(calls.filter(isDictionary).length, 0);
  assert.ok(structured.sources.every((s) => s.status === 'skipped'));
  assert.match(text, /Dictionaries not consulted/);
  assert.doesNotMatch(text, /sent to them|outside dictionaries\.$/);
});

test('the eleventh form known only from a dictionary is listed uncounted', async () => {
  const names = Array.from({ length: 11 }, (_, i) => `Wasa${'abcdefghijk'[i]}`);
  const calls = install({ dictionaries: { idiotikon: names } });
  const { structured } = await run({ term: 'Wasser' }, 1725);
  assertLookedUp(calls);
  assert.deepEqual(structured.omitted_forms, [{ form: 'Wasak', origin: ['idiotikon'], records_added: null, reason: 'form_limit' }]);
  assert.ok(!queriesOf(calls).some((q) => q?.includes('Wasak')), 'neither counted alone nor in the total');
  assert.equal(structured.sources[0].forms, 11);
});

test('a dictionary neither clears a form for use nor holds a rule form back', async () => {
  const calls = install({
    totals: { 'Leeb -Laib': 5000, 'Layb -Laib': 300 },
    dictionaries: { idiotikon: ['Leeb', 'Layb'] },
  });
  const { structured, text } = await run({ term: 'Laib' }, 1726);
  assertLookedUp(calls);
  const f = byForm(structured);
  assert.equal(f.Leeb.language_share, 1);
  assert.deepEqual([f.Leeb.outcome, f.Leeb.flags, f.Leeb.origin], ['check', ['not_rule_derived'], ['idiotikon']]);
  assert.deepEqual([f.Layb.outcome, f.Layb.flags, f.Layb.origin], ['keep', [], ['rule', 'idiotikon']]);
  assert.deepEqual(f.Layb.links, ['https://digital.idiotikon.ch/p/lem/Layb']);
  assert.ok(text.includes(f.Leeb.links[0]) && text.includes(f.Layb.links[0]));
});

test('a failed count of all new forms does not stop the call', async () => {
  const failing = { totals: { ...HEIRAT.totals }, langs: HEIRAT.langs, hits: HEIRAT.hits };
  install(failing);
  const inner = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    const q = init?.body && JSON.parse(init.body).variables.query;
    if (q?.split('|').length > 2) failing.totals[q] = { errors: [{ message: 'boom' }] };
    return inner(url, init);
  };
  const { structured } = await run({ term: 'Heirat' }, 1727);
  assert.equal(structured.all_new.records_added, null);
  assert.equal(structured.incomplete, true);
  assert.equal(byForm(structured).Heirath.outcome, 'keep');
});

test('a trailing * is accepted in used_forms only, and no other operator anywhere', () => {
  const ok = (args) => spellingInputSchema.safeParse({ term: 'Pocken', ...args }).success;
  assert.ok(ok({ used_forms: ['Kuhpocken*', 'Weh-Mutter', 'Blattern'] }));
  assert.ok(!ok({ candidates: ['Kuhpocken*'] }));
  for (const bad of ['*Pocken', 'a|b', 'Pocken~1', 'Weh Mutter*', 'P*', '-Pocken', '"Pocken"']) {
    assert.ok(!ok({ used_forms: [bad] }), `used_forms: ${bad}`);
    assert.ok(!ok({ candidates: [bad] }), `candidates: ${bad}`);
  }
});

test('a form the word list is sure of is kept, whichever rule makes it or none', async () => {
  install({
    totals: { 'Heurath -Heirat': 5015, 'Haaken -Haken': 40, 'Haacken -Haken': 30, 'Spange -Haken': 9000 },
    langs: { 'Haacken -Haken': [['Niederländisch', 30]] },
  });
  const heirat = byForm((await run({ term: 'Heirat' }, 1733)).structured);
  assert.deepEqual([heirat.Heurath.outcome, heirat.Heurath.flags, heirat.Heurath.origin], ['keep', [], ['rule', 'dtak']]);

  const ranked = (await run({ term: 'Haken', candidates: ['Spange'], max_forms: 1 }, 1738)).structured;
  assert.deepEqual(ranked.forms.map((x) => x.form), ['Haaken'], 'it outranks a larger model form');

  const { structured, text } = await run({ term: 'Haken' }, 1733);
  const f = byForm(structured);
  assert.deepEqual([f.Haaken.outcome, f.Haaken.flags, f.Haaken.origin], ['keep', [], ['dtak']]);
  assert.deepEqual([f.Haacken.outcome, f.Haacken.flags], ['check', ['foreign_language']], 'the language check still applies');
  assert.match(text, /keep {3}Haaken {3}\+40 added, 100% German {3}\[word list dtak\]/);
});

test('a rule form that mostly means another word is checked, in both directions', async () => {
  install({ totals: { 'Hacken -Haken': 700, 'Haken -Hacken': 700, 'Masse -Maße': 700, 'Maße -Masse': 700, 'Consens -Konsens': 700 } });
  // Consens is in the word list, but under 80% of its uses mean this word.
  for (const [term, form] of [['Haken', 'Hacken'], ['Hacken', 'Haken'], ['Maße', 'Masse'], ['Masse', 'Maße'], ['Konsens', 'Consens']]) {
    const f = byForm((await run({ term }, 1734)).structured)[form];
    assert.deepEqual([f.outcome, f.flags], ['check', ['rule_can_change_word']], form);
  }
});

test('a list form with few texts or often another word is checked unless a rule makes it', async () => {
  install({ totals: { 'Thir -Tier': 50, 'Bärn -Bern': 50, 'Reyse -Reise': 50 } });
  const formOf = async (term, form) => byForm((await run({ term }, 1735)).structured)[form];
  assert.deepEqual((await formOf('Tier', 'Thir')).flags, ['not_rule_derived']);
  assert.deepEqual((await formOf('Bern', 'Bärn')).flags, ['not_rule_derived']);
  assert.equal((await formOf('Reise', 'Reyse')).outcome, 'keep');
});

test('a word typed the Swiss way gets the ß word and its spellings', async () => {
  install({ totals: { 'Straße -Strasse': 900, 'Strase -Strasse': 12 } });
  const f = byForm((await run({ term: 'Strasse' }, 1736)).structured);
  assert.equal(f['Straße'].outcome, 'keep');
  assert.equal(f.Strase.outcome, 'keep');
});

test('list forms neither use up the dictionaries\' places nor are reported when they add nothing', async () => {
  const names = Array.from({ length: 10 }, (_, i) => `Jetza${'abcdefghij'[i]}`);
  const calls = install({ totals: { 'Jetzo -Jetzt': 100 }, dictionaries: { idiotikon: names } });
  const { structured } = await run({ term: 'Jetzt' }, 1737);
  assertLookedUp(calls);
  assert.equal(byForm(structured).Jetzo.outcome, 'keep');
  assert.deepEqual(structured.omitted_forms, []);
  assert.deepEqual(structured.no_records, names);
});

// French and Latin

const FRENCH = ['Französisch', 'Deutsch'];
const asFrench = (totals) => Object.fromEntries(Object.entries(totals).map(([q, n]) => [q, [[FRENCH[0], n]]]));

test('a French or Latin word never leaves for the dictionaries, and both channels say so', async () => {
  for (const [term, word_language, year] of [['enfant', 'fr', 1780], ['lacrima', 'la', 1781]]) {
    const calls = install({});
    const { structured, text } = await run({ term, word_language }, year);
    assert.equal(calls.filter(isDictionary).length, 0, term);
    assert.equal(structured.applied.word_language, word_language);
    assert.ok(structured.sources.every((s) => s.status === 'skipped'));
    assert.match(text, /cover German only/);
    assert.doesNotMatch(text, /was sent to them|looked up in these outside/);
    stub.restore();
  }
});

test('a French word brings its plural and the old plurals, measured by their share of French', async () => {
  const totals = {
    enfant: 38000, 'enfants -enfant': 24000, 'enfans -enfant': 9000, 'enfant|enfants|enfans': 66000,
  };
  install({ totals, langs: { ...asFrench(totals), 'enfants -enfant': [['Deutsch', 23000], ['Französisch', 1000]] } });
  const { structured, text } = await run({ term: 'enfant', word_language: 'fr' }, 1782);
  const f = byForm(structured);
  assert.equal(f.enfans.outcome, 'keep');
  assert.equal(f.enfans.language_share, 1);
  assert.deepEqual(f.enfans.origin, ['rule', 'lem17', 'wikisource']);
  assert.deepEqual(f.enfants.flags, ['foreign_language']);
  assert.match(text, /enfans {3}\+9,000 added, 100% French {3}\[rule: plural\+nts_ns/);
});

test('a spelling only Wikisource lists is checked, one with counts in LEM17 is kept', async () => {
  const totals = { savoir: 5000, 'sçavoir -savoir': 700, 'sauoir -savoir': 60 };
  install({ totals, langs: asFrench(totals) });
  const f = byForm((await run({ term: 'savoir', word_language: 'fr' }, 1783)).structured);
  assert.equal(f['sçavoir'].outcome, 'keep');
  assert.deepEqual([f.sauoir.outcome, f.sauoir.flags], ['check', ['not_rule_derived']]);
});

test('a French plural that is mostly another word is checked, and so are its old spellings', async () => {
  const totals = {
    'mais -mai': 90000, 'fils -fil': 80000, 'fois -foi': 70000, 'foys -foi': 600, 'mois -moi': 50000, 'moys -moi': 500, 'foy -foi': 9000, 'enfants -enfant': 900,
  };
  install({ totals, langs: asFrench(totals) });
  for (const [term, form, outcome] of [
    ['mai', 'mais', 'check'], ['fil', 'fils', 'check'], ['foi', 'fois', 'check'], ['foi', 'foys', 'check'], ['moi', 'mois', 'check'], ['moi', 'moys', 'check'],
    ['foi', 'foy', 'keep'], ['enfant', 'enfants', 'keep'],
  ]) {
    const { structured } = await run({ term, word_language: 'fr' }, 1784);
    assert.equal(byForm(structured)[form].outcome, outcome, `${term} > ${form}`);
    assert.equal(structured.suggested_query.split('|').includes(form), outcome === 'keep', `${term} > ${form}`);
  }
});

test('a form that LEM17 finds to be often another word is checked, though Wikisource lists it too', async () => {
  const totals = { 'regne -règne': 700, 'regle -règle': 700 };
  install({ totals, langs: asFrench(totals) });
  for (const [term, form] of [['règne', 'regne'], ['règle', 'regle']]) {
    const f = byForm((await run({ term, word_language: 'fr' }, 1785)).structured)[form];
    assert.deepEqual([f.outcome, f.flags], ['check', ['rule_can_change_word']], form);
  }
});

test('a spelling that the two French lists file under different words is checked under the wrong one only', async () => {
  const totals = { 'guere -guerre': 700, 'gueres -guerre': 60, 'guere -guère': 700 };
  install({ totals, langs: asFrench(totals) });
  const war = byForm((await run({ term: 'guerre', word_language: 'fr' }, 1791)).structured);
  assert.deepEqual([war.guere.outcome, war.gueres.outcome], ['check', 'check']);
  const hardly = byForm((await run({ term: 'guère', word_language: 'fr' }, 1791)).structured);
  assert.equal(hardly.guere.outcome, 'keep');
});

test('the old spellings of an irregular plural are found under the singular', async () => {
  const totals = { 'yeux -œil': 9000, 'yeus -œil': 60, 'travaux -travail': 9000, 'trauaux -travail': 40, 'cieus -ciel': 30 };
  install({ totals, langs: asFrench(totals) });
  for (const [term, plural, old] of [['œil', 'yeux', 'yeus'], ['travail', 'travaux', 'trauaux'], ['ciel', null, 'cieus']]) {
    const f = byForm((await run({ term, word_language: 'fr' }, 1793)).structured);
    assert.equal(f[old].outcome, 'check', old);
    if (plural) assert.equal(f[plural].outcome, 'keep', plural);
  }
});

test('an accent rule that makes another modern word is checked', async () => {
  const totals = { 'prés -près': 700, 'pres -près': 900, 'romans -romand': 800, 'siécle -siècle': 500 };
  install({ totals, langs: asFrench(totals) });
  for (const [term, form, outcome] of [['près', 'prés', 'check'], ['près', 'pres', 'keep'], ['romand', 'romans', 'check'], ['siècle', 'siécle', 'keep']]) {
    assert.equal(byForm((await run({ term, word_language: 'fr' }, 1792)).structured)[form].outcome, outcome, `${term} > ${form}`);
  }
});

test('a candidate that differs from a known form only in capitals is one form', async () => {
  install({ totals: { 'heirath -Heirat': 31760 } });
  const { structured } = await run({ term: 'Heirat', candidates: ['heirath'] }, 1786);
  const f = byForm(structured);
  assert.deepEqual([f.heirath.inflections, f.heirath.records_added], [[], 31760]);
  assert.equal(structured.suggested_query, 'Heirat|heirath');
});

// Answers an OR query by the words in it, as a union without overlap.
const unionBackend = (records, language) => {
  const total = (query) => query.split(/ -/)[0].split('|').reduce((n, w) => n + (records[w] ?? 0), 0);
  const router = makeRouter({
    graphql: {
      Search: ({ query }) => ({ search: searchPayload([], { totalCount: total(query) }) }),
      FacetFilter: ({ query }) => ({ facetFiltered: facetPayload('language', [[language, total(query)]]) }),
    },
  });
  stub = installFetchStub(router);
  return stub.calls;
};

test('a Latin spelling is one entry with its endings, counted together beyond the base', async () => {
  const calls = unionBackend({ lacrima: 1700, lacrimae: 300, lacrimis: 100, lacryma: 200, lacrymae: 80, lacrymis: 40 }, 'Latein');
  const { structured, text } = await run({ term: 'lacrima', word_language: 'la' }, 1784);
  const entry = structured.forms.find((f) => [f.form, ...f.inflections].includes('lacryma'));
  assert.ok(entry.inflections.length > 1 && [entry.form, ...entry.inflections].includes('lacrymae'));
  assert.equal(entry.records_added, 320);
  assert.equal(entry.language_share, 1);
  assert.equal(entry.outcome, 'keep');
  const own = structured.forms.find((f) => f.rules.includes('endings'));
  assert.equal(own.records_added, 400);
  for (const w of ['lacrimae', 'lacryma', 'lacrymis']) {
    assert.ok(structured.suggested_query.split('|').includes(w), w);
    assert.ok(text.includes(w), w);
  }
  assert.ok(!queriesOf(calls).some((q) => /\|.* -/.test(q ?? '')), 'no query excludes after an OR');
  assert.ok(calls.length < 40, `${calls.length} requests`);
});

test('used Latin forms and stems leave the entries, and a candidate joins the entry that holds it', async () => {
  unionBackend({ lacrima: 1700, lacrimae: 300, lacryma: 200, lachryma: 90 }, 'Latein');
  const { structured } = await run(
    { term: 'lacrima', word_language: 'la', used_forms: ['lacrim*', 'lacryma'], candidates: ['lachryma'] }, 1785,
  );
  const formsOf = (f) => [f.form, ...f.inflections];
  const all = structured.forms.flatMap(formsOf);
  assert.ok(!all.some((w) => w.startsWith('lacrim') || w === 'lacryma'), all.join());
  assert.equal(new Set(all).size, all.length, 'no form twice');
  const entry = structured.forms.find((f) => formsOf(f).includes('lachryma'));
  assert.deepEqual([entry.form, entry.origin], ['lachryma', ['model', 'latin']]);
});

test('two candidates of one Latin spelling are one entry, counted once', async () => {
  unionBackend({ lacrima: 1700, lachryma: 60, lachrymae: 40 }, 'Latein');
  const { structured } = await run({ term: 'lacrima', word_language: 'la', candidates: ['lachryma', 'lachrymae'] }, 1794);
  const holding = structured.forms.filter((f) => [f.form, ...f.inflections].some((w) => /^lachryma/.test(w)));
  assert.equal(holding.length, 1);
  assert.deepEqual([holding[0].records_added, holding[0].outcome, holding[0].origin], [100, 'keep', ['model', 'latin']]);
});

test('the f that OCR reads for a long s is one more Latin entry, named as a misreading in both channels', async () => {
  const backend = { possessio: 100, poffeffio: 900, poffeffionem: 400, casus: 90, cafus: 300, cafu: 200 };
  unionBackend(backend, 'Latein');
  const { structured, text } = await run({ term: 'possessio', word_language: 'la' }, 1796);
  const misread = structured.forms.filter((f) => f.rules.includes('ocr_long_s'));
  assert.equal(misread.length, 1);
  assert.deepEqual([misread[0].records_added, misread[0].outcome], [1300, 'keep']);
  assert.ok(structured.suggested_query.split('|').includes('poffeffionem'));
  assert.match(text, /ocr_long_s are misreadings by the OCR/);

  const short = (await run({ term: 'casus', word_language: 'la' }, 1797)).structured;
  const outcomeOf = (w) => short.forms.find((f) => [f.form, ...f.inflections].includes(w)).outcome;
  assert.deepEqual([outcomeOf('cafus'), outcomeOf('cafu')], ['keep', 'check'], 'a short form may be a piece of another word');

  const late = await run({ term: 'possessio', word_language: 'la' }, 1850);
  assert.ok(!late.structured.forms.some((f) => f.rules.includes('ocr_long_s')));
  assert.doesNotMatch(late.text, /ocr_long_s/);
});

test('the ligature is a Latin entry of its own at any date, and the f-forms come with it too', async () => {
  unionBackend({ quaestio: 100, quæstio: 300, quaeftio: 500, quæftio: 900 }, 'Latein');
  const { structured, text } = await run({ term: 'quaestio', word_language: 'la' }, 1798);
  const by = (rule) => structured.forms.filter((f) => f.rules.includes(rule)).map((f) => [f.records_added, f.outcome]);
  assert.deepEqual(by('ligature'), [[300, 'keep']]);
  assert.deepEqual(by('ocr_long_s'), [[1400, 'keep']]);
  assert.equal(structured.combined.records, 1800);
  assert.match(text, /quæftio/);

  const late = (await run({ term: 'quaestio', word_language: 'la' }, 1851)).structured;
  assert.ok(late.suggested_query.split('|').includes('quæstio'));
  assert.ok(!late.suggested_query.includes('f'));
});

test('the ß that OCR reads for a German tz is named as a misreading, and checked where it is another word', async () => {
  unionBackend({ Gesetz: 100, Geseß: 70, Schutz: 100, Schuß: 90 }, 'Deutsch');
  const { structured, text } = await run({ term: 'Gesetz' }, 1799);
  const misread = byForm(structured).Geseß;
  assert.deepEqual([misread.rules, misread.records_added, misread.outcome], [['ocr_tz'], 70, 'keep']);
  assert.match(text, /ocr_tz are misreadings by the OCR/);

  const other = await run({ term: 'Schutz' }, 1801);
  assert.equal(byForm(other.structured).Schuß.outcome, 'check');
});

test('the ſ that the OCR kept is one entry for the sure and the used forms, in German at any date', async () => {
  unionBackend({ Verfassung: 100, Verfassungen: 50, Verfaſſung: 40, Verfaſſungen: 20 }, 'Deutsch');
  const { structured, text } = await run({ term: 'Verfassung', used_forms: ['Verfassungen'] }, 1852);
  const kept = structured.forms.filter((f) => f.rules.includes('long_s'));
  assert.deepEqual(kept.map((f) => [f.form, f.records_added, f.outcome]), [['Verfaſſung', 60, 'keep']]);
  assert.ok(kept[0].inflections.includes('Verfaſſungen'));
  assert.equal(structured.combined.records, 210);
  assert.match(text, /long_s have the long s/);
});

test('the ſ-forms of a doubtful form are not used', async () => {
  unionBackend({ Wiese: 100, Wieſe: 40, Wieſſe: 30 }, 'Deutsch');
  const { structured } = await run({ term: 'Wiese' }, 1803);
  const words = structured.suggested_query.split('|');
  assert.ok(words.includes('Wieſe') && !words.includes('Wieſſe'));
});

test('a used misreading of tz does not turn the ſ-forms into misreadings', async () => {
  unionBackend({ Gesetz: 100, Geseß: 70, Geſetz: 60, Geſeß: 20 }, 'Deutsch');
  const { structured } = await run({ term: 'Gesetz', used_forms: ['Geseß'] }, 1804);
  const ruleOf = (w) => structured.forms.find((f) => [f.form, ...f.inflections].includes(w)).rules;
  assert.deepEqual([ruleOf('Geſetz'), ruleOf('Geſeß')], [['long_s'], ['ocr_tz']]);
});

test('French and Latin have the ſ-forms before 1850 only, and those whose f-form is another word too', async () => {
  unionBackend({ raison: 100, raiſon: 40 }, 'Französisch');
  const early = (await run({ term: 'raison', word_language: 'fr' }, 1805)).structured;
  assert.ok(early.suggested_query.split('|').includes('raiſon'));
  const late = (await run({ term: 'raison', word_language: 'fr' }, 1853)).structured;
  assert.ok(!late.forms.some((f) => /long_s/.test(f.rules.join())));
  stub.restore();
  unionBackend({ quaestio: 90, quæſtio: 80, sors: 100, ſorte: 30, forte: 900 }, 'Latein');
  const words = async (term, year) => (await run({ term, word_language: 'la' }, year)).structured.suggested_query.split('|');
  assert.ok((await words('quaestio', 1806)).includes('quæſtio'));
  const sors = await words('sors', 1807);
  assert.ok(sors.includes('ſorte') && !sors.includes('forte'));
});

test('a French word has its f-forms as one entry, its plural with it, and none that is another word', async () => {
  unionBackend({ question: 100, queftion: 60, queftions: 30, sorte: 100, forte: 900, ſorte: 40 }, 'Französisch');
  const { structured, text } = await run({ term: 'question', word_language: 'fr' }, 1808);
  const misread = structured.forms.filter((f) => f.rules.includes('ocr_long_s'));
  assert.deepEqual(misread.map((f) => [f.form, f.inflections, f.records_added, f.outcome]), [['queftion', ['queftions'], 90, 'keep']]);
  assert.match(text, /ocr_long_s are misreadings by the OCR/);
  const words = (await run({ term: 'sorte', word_language: 'fr' }, 1809)).structured.suggested_query.split('|');
  assert.ok(words.includes('ſorte') && !words.includes('forte'));
});

test("a French word has its forms with l' and d' as one entry, in every reading, where full text is searched", async () => {
  unionBackend({ histoire: 100, "\"l'histoire\"": 60, "\"d'histoires\"": 5, "\"l'hiftoire\"": 20 }, 'Französisch');
  const { structured, text } = await run({ term: 'histoire', word_language: 'fr' }, 1810);
  const [entry, ...more] = structured.forms.filter((f) => f.rules.includes('elided'));
  assert.deepEqual([more.length, entry.form, entry.records_added, entry.outcome], [0, "l'histoire", 85, 'keep']);
  assert.ok(entry.inflections.includes("d'histoires") && !entry.inflections.includes("l'histoires"));
  assert.match(text, /marked elided are the same word with l' or d'/);

  const late = (await run({ term: 'histoire', word_language: 'fr' }, 1854)).structured.forms.find((f) => f.rules.includes('elided'));
  assert.ok(late && !late.inflections.some((f) => /ſ|hif/.test(f)), 'no long s, but still elided');
  const title = (await run({ term: 'histoire', word_language: 'fr', scope: 'title' }, 1811)).structured;
  assert.ok(!title.forms.some((f) => f.rules.includes('elided')));
  assert.ok(!(await run({ term: 'maison', word_language: 'fr' }, 1812)).structured.forms.some((f) => f.rules.includes('elided')));
});

test('a used elided form is not elided again, and a term with its article is sent back', async () => {
  unionBackend({ histoire: 100, "\"d'histoire\"": 60 }, 'Französisch');
  const { structured } = await run({ term: 'histoire', word_language: 'fr', used_forms: ["l'histoire"] }, 1813);
  const forms = structured.forms.flatMap((f) => [f.form, ...f.inflections]);
  assert.equal(new Set(forms).size, forms.length);
  assert.ok(forms.includes("d'histoire") && !forms.includes("l'histoire"));
  await assert.rejects(run({ term: "l'histoire", word_language: 'fr' }, 1814), /not a dictionary form/);
  assert.deepEqual(spellingInputSchema.parse({ term: 'histoire', used_forms: ['l’histoire'] }).used_forms, ["l'histoire"], 'full text matches the straight one only');
});

test('an elided form is kept in books of other languages, where a long s form is checked', async () => {
  unionBackend({ usage: 100, "\"l'usage\"": 60, uſage: 40 }, 'Deutsch');
  const { structured } = await run({ term: 'usage', word_language: 'fr' }, 1815);
  const outcomeOf = (rule) => structured.forms.find((f) => f.rules.includes(rule)).outcome;
  assert.deepEqual([outcomeOf('elided'), outcomeOf('long_s')], ['keep', 'check']);
});

test('a Latin spelling that only a rule makes is checked', async () => {
  unionBackend({ caecus: 900, coecus: 400, coeca: 100 }, 'Latein');
  const { structured } = await run({ term: 'caecus', word_language: 'la' }, 1786);
  const entry = structured.forms.find((f) => [f.form, ...f.inflections].includes('coecus'));
  assert.deepEqual([entry.outcome, entry.rules], ['check', ['one_letter']]);
  assert.ok(!structured.suggested_query.includes('coec'));
});

test('the passages of an entry come from its endings when its first form has none', async () => {
  // Only coecis has a hit; coeca, coecus and the rest are counted but found in no passage.
  const router = makeRouter({
    graphql: {
      Search: ({ query, size }) => {
        const words = query.split(/ -/)[0].split('|');
        const total = words.reduce((n, w) => n + (/^coec/.test(w) ? 30 : 0), 0);
        const hit = size > 0 && query === 'coeci' ? [rec('id-coeci', 'De coecis', '1788', ['oculi <em>coeci</em>'])] : [];
        return { search: searchPayload(hit, { totalCount: total }) };
      },
      FacetFilter: { facetFiltered: facetPayload('language', [['Latein', 900]]) },
    },
  });
  stub = installFetchStub(router);
  const { structured } = await run({ term: 'caecus', word_language: 'la' }, 1788);
  const entry = structured.forms.find((f) => [f.form, ...f.inflections].includes('coecus'));
  assert.notEqual(entry.form, 'coeci');
  assert.deepEqual(entry.samples.map((x) => x.id), ['id-coeci']);
});

test('a word the lists do not know is called unknown, in both channels', async () => {
  unionBackend({ scribere: 300, scribebat: 20 }, 'Latein');
  const { structured, text } = await run({ term: 'scribere', word_language: 'la' }, 1789);
  assert.deepEqual([structured.in_word_lists, structured.headwords], [false, []]);
  assert.match(text, /not in the Latin word list.*nouns and adjectives/);
  assert.match(text, /no spelling was tried for it\./);
  const own = await run({ term: 'scribere', word_language: 'la', candidates: ['scribebat'] }, 1795);
  assert.match(own.text, /only the forms you gave were tried\./);
  assert.doesNotMatch(own.text, /no spelling was tried/);
  const known = (await run({ term: 'lacrima', word_language: 'la' }, 1790)).structured;
  assert.deepEqual([known.in_word_lists, known.headwords], [true, []]);
});

test('an inflected Latin word is looked up under its dictionary form, and both channels say so', async () => {
  unionBackend({ lacrimae: 300, lacrima: 1700, lacryma: 200 }, 'Latein');
  const { structured, text } = await run({ term: 'lacrimae', word_language: 'la' }, 1796);
  assert.deepEqual([structured.term, structured.in_word_lists, structured.headwords], ['lacrimae', true, ['lacrima']]);
  const words = structured.suggested_query.split('|');
  assert.ok(['lacrimae', 'lacrima', 'lacryma'].every((w) => words.includes(w)), structured.suggested_query);
  assert.match(text, /looked up under "lacrima"/);
});

test('an inflected form of several Latin words names them and picks none', async () => {
  unionBackend({ rei: 300, rerum: 900 }, 'Latein');
  const { structured, text } = await run({ term: 'rei', word_language: 'la' }, 1797);
  assert.deepEqual([structured.in_word_lists, structured.headwords], [false, ['res', 'reus']]);
  assert.equal(structured.suggested_query, 'rei');
  assert.match(text, /form of "res" or "reus".*one of them as `term`/);
});

test('a Latin word that is also an ending of a likelier one is looked up as it is, and names that one', async () => {
  unionBackend({ deum: 300, deus: 900 }, 'Latein');
  const { structured, text } = await run({ term: 'deum', word_language: 'la' }, 1798);
  assert.deepEqual([structured.in_word_lists, structured.headwords], [true, ['deum', 'deus']]);
  assert.match(text, /"deum" was looked up as a word of its own.*form of "deus"/);
  assert.doesNotMatch(text, /its dictionary form/);
});

test('an entry without passages does not cost a search for every ending', async () => {
  const calls = install({ totals: {}, langs: {} });
  const { structured } = await run({ term: 'caecus', word_language: 'la' }, 1789);
  const [entry] = structured.forms.filter((f) => f.inflections.length > SPELLING_SAMPLED_FORMS_MAX);
  assert.ok(entry && !entry.samples?.length, 'the case needs a long entry without passages');
  const own = new Set([entry.form, ...entry.inflections]);
  const asked = new Set(calls.filter((c) => c.variables?.size > 0).map((c) => c.variables.query).filter((q) => own.has(q)));
  assert.equal(asked.size, SPELLING_SAMPLED_FORMS_MAX);
});

test('a query takes the entries that add most, and of one too long for the rest its first forms', () => {
  const small = { forms: ['cc'], added: 5 };
  const large = { forms: ["l'aa", "d'aa"], added: 50 };
  const fit = (max) => { const m = fitForms('base', [small, large], max); return [m.get(large), m.get(small)]; };
  assert.deepEqual(fit('base|"l\'aa"|"d\'aa"|cc'.length), [["l'aa", "d'aa"], ['cc']], 'a query of just the limit fits');
  assert.deepEqual(fit('base|"l\'aa"|"d\'aa"'.length), [["l'aa", "d'aa"], []]);
  assert.deepEqual(fit('base|"l\'aa"'.length), [["l'aa"], []]);
  assert.deepEqual(fit(3), [[], []], 'a base past the limit takes nothing');
});

test('a suggested query stays within what sgbr_search takes, and names the forms it has no room for', async () => {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const used = Array.from({ length: 40 }, (_, i) => `wort${letters[i % 26]}${letters[i / 26 | 0]}`.padEnd(40, 'x'));
  const unlimited = new Proxy({}, { get: () => 100 });
  const calls = unionBackend(unlimited, 'Französisch');
  const { structured, text } = await run({ term: 'éblouissement', word_language: 'fr', used_forms: used, max_forms: 25 }, 1816);
  const query = structured.suggested_query;
  assert.ok(query.length <= MAX_QUERY_LEN && query.length > MAX_QUERY_LEN - 100, `${query.length} characters`);
  assert.ok(queriesOf(calls).includes(query), 'the combined count is that of the query given');

  const words = query.split('|').map((w) => w.replaceAll('"', ''));
  const kept = structured.forms.filter((f) => f.outcome === 'keep').flatMap((f) => [f.form, ...f.inflections]);
  assert.deepEqual(new Set(kept), new Set(words.filter((w) => w !== 'éblouissement' && !used.includes(w))), 'a keep form is in the query');
  for (const f of structured.forms.filter((x) => x.outcome === 'keep')) {
    assert.equal(f.records_added, 100 * (1 + f.inflections.length), `${f.form} is counted as given`);
  }
  const left = structured.omitted_forms.filter((o) => o.reason === 'query_length');
  assert.ok(left.length && left.every((o) => !words.includes(o.form)));
  const line = text.split('\n').find((l) => l.startsWith('Good forms left out'));
  for (const o of left) assert.ok(line.includes(o.form), o.form);
  assert.doesNotMatch(text, /Left out by limits/);
});

test('a whole suggested query can come back as the used forms, and one past the limit of a search is refused unsent', async () => {
  const calls = unionBackend(new Proxy({}, { get: () => 100 }), 'Latein');
  const first = (await run({ term: 'obscenus', word_language: 'la', max_forms: 25 }, 1817)).structured;
  const used = first.suggested_query.split('|').slice(1);
  assert.ok(used.length > 100, `${used.length} forms`);
  const args = spellingInputSchema.parse({ term: 'obscenus', word_language: 'la', used_forms: used });
  assert.equal((await run({ ...args, year_to: 1900 }, 1818)).structured.baseline.query, first.suggested_query);

  calls.length = 0;
  const long = Array.from({ length: 60 }, (_, i) => `wort${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${'abc'[i / 26 | 0]}`.padEnd(40, 'x'));
  await assert.rejects(run({ term: 'obscenus', word_language: 'la', used_forms: long }, 1819), { message: /2,048/, suggestion: /one search only/ });
  assert.equal(calls.length, 0);
});

test('an Italian word has its plural, its old spellings and its elided forms, and never leaves for the dictionaries', async () => {
  const calls = unionBackend({ ufficio: 100, uffici: 50, uffizio: 40, ufficj: 30, "\"l'ufficio\"": 20, "\"dell'ufficio\"": 60, "\"d'uffici\"": 5 }, 'Italienisch');
  const { structured, text } = await run({ term: 'ufficio', word_language: 'it' }, 1820);
  const of = (w) => structured.forms.find((f) => [f.form, ...f.inflections].includes(w));
  assert.deepEqual(['uffici', 'ufficj', 'uffizio', "l'ufficio", "dell'ufficio"].map((w) => of(w).outcome), ['keep', 'keep', 'check', 'keep', 'keep']);
  assert.notEqual(of("l'ufficio"), of("dell'ufficio"), 'the article alone is no proof of Italian');
  assert.ok(of("d'uffici") && !of("dell'uffici"));
  assert.ok(!calls.some(isDictionary));
  assert.match(text, /\(Italian\).*\n[^]*marked elided are the same word with l', d', dell'/);
  await assert.rejects(run({ term: "dell'ufficio", word_language: 'it' }, 1821), { suggestion: /term "ufficio"/ });
  const title = (await run({ term: 'ufficio', word_language: 'it', scope: 'title' }, 1822)).structured;
  assert.ok(!title.forms.some((f) => f.rules.includes('elided')));
});

test('an Italian plural that is another word too is checked, and has no long s or elided forms', async () => {
  unionBackend({ arto: 100, arti: 900, "\"d'arti\"": 50 }, 'Italienisch');
  const { structured } = await run({ term: 'arto', word_language: 'it' }, 1823);
  assert.equal(byForm(structured).arti.outcome, 'check');
  assert.ok(!structured.suggested_query.includes('arti'));
});

test('an Italian spelling from the list is one entry with its plural, always checked', async () => {
  unionBackend({ spagnolo: 100, spagnuolo: 80, spagnuoli: 70, spagnoli: 60 }, 'Italienisch');
  const { structured, text } = await run({ term: 'spagnolo', word_language: 'it', language: ['Italienisch'] }, 1833);
  const entry = byForm(structured).spagnuolo;
  assert.deepEqual([entry.origin, entry.inflections, entry.outcome, entry.flags], [['liita'], ['spagnuoli'], 'check', ['not_rule_derived']]);
  assert.ok(!structured.suggested_query.includes('spagnuolo'));
  assert.match(text, /word list liita/);
});

test('a filter on Italian alone keeps forms that mostly find other books, and both channels say so', async () => {
  // Every form is found mostly in books of another language.
  const outcome = async (language, year) => {
    unionBackend({ gennaio: 100, gennajo: 60 }, 'Latein');
    const { structured, text } = await run({ term: 'gennaio', word_language: 'it', language }, year);
    stub.restore();
    return { structured, text, entry: structured.forms.find((f) => [f.form, ...f.inflections].includes('gennajo')) };
  };
  const own = await outcome(['Italienisch'], 1824);
  assert.deepEqual([own.entry.outcome, own.entry.flags], ['keep', []]);
  assert.match(own.structured.suggested_query_note, /Only with the language filter Italienisch/);
  assert.ok(own.text.includes(own.structured.suggested_query_note));
  for (const [language, year] of [[undefined, 1825], [['Italienisch', 'Deutsch'], 1826]]) {
    const other = await outcome(language, year);
    assert.ok(other.entry.flags.includes('foreign_language'), String(language));
    assert.equal(other.structured.suggested_query_note, null);
  }
});

test('for German, French and Latin the share decides under their own filter too', async () => {
  for (const [args, form, year] of [
    [{ term: 'Heirat', language: ['Deutsch'] }, 'Heirath', 1827],
    [{ term: 'raison', word_language: 'fr', language: ['Französisch'] }, 'raiſon', 1828],
    [{ term: 'lacrima', word_language: 'la', language: ['Latein'] }, 'lacryma', 1829],
  ]) {
    unionBackend({ [args.term]: 100, [form]: 60 }, 'Italienisch');
    const { structured } = await run(args, year);
    assert.ok(structured.forms.find((f) => [f.form, ...f.inflections].includes(form)).flags.includes('foreign_language'), form);
    assert.equal(structured.suggested_query_note, null);
    stub.restore();
  }
});

test('an English word has both countries\' spellings, and never leaves for the dictionaries', async () => {
  const calls = unionBackend({ colour: 100, colours: 50, color: 40, colors: 30 }, 'Englisch');
  const { structured, text } = await run({ term: 'colour', word_language: 'en' }, 1835);
  const entry = structured.forms.find((f) => [f.form, ...f.inflections].includes('color'));
  assert.deepEqual([entry.outcome, entry.rules], ['keep', ['our_or']]);
  assert.ok(structured.suggested_query.includes('color'));
  assert.ok(!calls.some(isDictionary));
  assert.match(text, /\(English\)/);
});

test('an English form that is a word of its own is checked; the filter on English alone is trusted', async () => {
  unionBackend({ satire: 100, satyr: 60 }, 'Englisch');
  const { structured } = await run({ term: 'satire', word_language: 'en' }, 1836);
  assert.equal(byForm(structured).satyr.outcome, 'check');
  assert.ok(!structured.suggested_query.includes('satyr'));
  stub.restore();
  unionBackend({ connection: 100, connexion: 60 }, 'Deutsch');
  const connexion = (s) => s.forms.find((f) => [f.form, ...f.inflections].includes('connexion')).outcome;
  const plain = (await run({ term: 'connection', word_language: 'en' }, 1838)).structured;
  assert.equal(connexion(plain), 'check');
  const own = (await run({ term: 'connection', word_language: 'en', language: ['Englisch'] }, 1837)).structured;
  assert.equal(connexion(own), 'keep');
  assert.match(own.suggested_query_note, /Only with the language filter Englisch/);
});
