// Offline unit tests for the query refusal and warning detectors, the
// single-owner text mirror, and the response applier (src/lib/warnings.js). Pure functions, no
// network. The three query tools declare a `warnings` output field, asserted
// here against their shipped schemas so the contract can't silently drift.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertQuery, detectQueryError, detectQueryWarnings, detectSameDimensionFacetWarnings,
  detectSpellingWarnings, detectVocabularyWarnings, mirrorWarnings, withWarnings,
} from '../src/lib/warnings.js';
import { ToolError } from '../src/lib/errors.js';
import { outputSchema as searchOutput } from '../src/tools/search.js';
import { outputSchema as facetOutput } from '../src/tools/facet_values.js';
import { outputSchema as autocompleteOutput } from '../src/tools/autocomplete.js';

// --- detectQueryError: the whole-corpus forms ----------------------------------

for (const [form, queries, suggestion] of [
  ['wrapped in parentheses (the backend empties it)',
    ['(Cholera)', '(Cholera*) | (choléra*)', '( Cholera )', '((Cholera))', '  (Cholera Karte)  '], /Remove the parentheses/],
  ['that is only whitespace (the trim would make it the empty query)',
    [' ', '   ', '\t\n'], /pass "" explicitly/],
]) {
  test(`refuses a query ${form}`, () => {
    for (const q of queries) {
      const e = detectQueryError(q);
      assert.ok(e, `expected a refusal for: ${JSON.stringify(q)}`);
      assert.match(e.message, /whole corpus/i);
      assert.match(e.suggestion, suggestion);
    }
  });
}

test('assertQuery raises the refusal as a ToolError and passes clean queries through', () => {
  assert.throws(() => assertQuery({ query: '(Cholera)' }), ToolError);
  assert.doesNotThrow(() => assertQuery({ query: 'Cholera' }));
  assert.doesNotThrow(() => assertQuery({ query: '' }));
  assert.doesNotThrow(() => assertQuery({}));
});

// A leading "-" is an exact exclusion (`-Karte Basel` = Basel minus Karte), so
// it is a real query, not a whole-corpus form.
test('does not refuse partial, quoted or inner parentheses, nor any "-"', () => {
  for (const q of ['(Cholera', 'Cholera)', 'Cholera (1831)', '(Cholera) Karte', '"(Cholera)"',
    'Karte -Basel', '-Karte Basel', '-Karte', 'Cholera-Epidemie', '', 'Cholera']) {
    assert.equal(detectQueryError(q), null, `unexpected refusal for: ${JSON.stringify(q)} ("" is the documented whole-corpus query)`);
  }
  assert.equal(detectQueryError(undefined), null);
});

// --- detectQueryWarnings: parser traps ----------------------------------------

test('flags standalone uppercase AND/OR/NOT as literal terms', () => {
  for (const q of ['Basel AND Bern', 'Basel OR Bern', 'NOT Basel', 'a AND b OR c']) {
    const w = detectQueryWarnings(q);
    assert.equal(w.length, 1, `expected one warning for: ${q}`);
    assert.match(w[0], /literal search term/i);
    assert.match(w[0], /a\|b/, 'should suggest the symbolic operators');
  }
});

test('names which operators appeared, de-duplicated', () => {
  assert.match(detectQueryWarnings('a AND b AND c')[0], /Treating AND /);
  assert.match(detectQueryWarnings('a AND b OR c')[0], /Treating AND\/OR /);
});

test('does not flag operators inside a quoted phrase', () => {
  assert.deepEqual(detectQueryWarnings('"Sturm AND Drang"'), []);
  assert.deepEqual(detectQueryWarnings('"black OR white" cats'), []);
});

test('does not flag lowercase and/or/not or operator substrings inside words', () => {
  assert.deepEqual(detectQueryWarnings('katze and hund'), []); // lowercase = ordinary words
  assert.deepEqual(detectQueryWarnings('DOCTOR GRANDOR MOOR'), []); // AND/OR embedded, no boundary
});

// --- detectQueryWarnings: field:value ------------------------------------------

test('flags field:value syntax', () => {
  for (const q of ['title:Basel', 'author:Burckhardt', 'a b subject:law']) {
    const w = detectQueryWarnings(q);
    assert.ok(w.some((x) => /field:value/i.test(x)), `expected a field:value warning for: ${q}`);
    assert.ok(w.some((x) => /scope/i.test(x)), 'should point to the scope argument');
  }
});

test('flags field:value after a - or | operator', () => {
  for (const q of ['Basel -author:Burckhardt', 'Karte|title:Plan']) {
    const w = detectQueryWarnings(q).filter((x) => /field:value/i.test(x));
    assert.equal(w.length, 1, `expected exactly one field:value warning for: ${q}`);
  }
});

test('does not flag hyphenated or piped plain terms', () => {
  for (const q of ['Cholera-Epidemie', 'Karte|Plan', 'http://x.y|z']) {
    assert.deepEqual(detectQueryWarnings(q), [], q);
  }
});

test('does not mistake a URL scheme or a time for field:value', () => {
  assert.deepEqual(detectQueryWarnings('http://example.org/foo'), []);
  assert.deepEqual(detectQueryWarnings('https://d-nb.info/gnd/118516531'), []);
  assert.deepEqual(detectQueryWarnings('12:30'), []); // digit-led, not a field
});

// --- detectQueryWarnings: curly apostrophe --------------------------------------

test('flags a curly apostrophe where full text is searched, and gives the straight form', () => {
  for (const scope of ['all', 'fulltext']) {
    for (const q of ['l’histoire', '"l’histoire de France"', 'histoire|l’histoire']) {
      const w = detectQueryWarnings(q, scope);
      assert.equal(w.length, 1, `expected one warning for ${q} in ${scope}`);
      assert.match(w[0], /curly apostrophe.*Search again.*l'histoire/);
    }
  }
});

test('does not flag a straight or lone apostrophe, a form that is there with the straight one, or a catalogue scope', () => {
  for (const q of ["l'histoire", '’', 'Voss’ Luise', "l’histoire|L'Histoire"]) {
    assert.deepEqual(detectQueryWarnings(q, 'all'), [], q);
  }
  for (const scope of ['title', 'author', undefined]) assert.deepEqual(detectQueryWarnings('l’histoire', scope), [], scope);
});

test('does not flag colons inside a quoted phrase', () => {
  assert.deepEqual(detectQueryWarnings('"Basel: a history"'), []);
});

test('can report both trap kinds at once', () => {
  const w = detectQueryWarnings('title:Basel AND Bern');
  assert.equal(w.length, 2, 'expected a boolean warning and a field:value warning');
});

// --- detectQueryWarnings: clean / degenerate inputs ----------------------------

test('returns no warnings for clean or empty queries', () => {
  for (const q of ['', 'Basel', '+Basel +Bern', 'Über die Räuber', 'stadt*', 'haus~1', undefined, null, 42]) {
    assert.deepEqual(detectQueryWarnings(q), [], `expected no warnings for: ${String(q)}`);
  }
});

// The parser's inner-parenthesis and mid-word-wildcard traps are guidance in
// src/guide.md and the tool description, NOT warnings — a detector
// for them misfired on ordinary punctuation (see warnings.js). Pinned so it is
// not re-added by accident.
test('does not warn on the guidance-only parser traps', () => {
  for (const q of ['Cholera* | Karte*', 'Basel Karte*', 'Karte -Basel', 'Cholera (1831)',
    'Karte*, Basel', 'Wer war Burckhardt?', '"Stadtplan Basel"~6 Karte']) {
    assert.deepEqual(detectQueryWarnings(q), [], `expected no warnings for: ${q}`);
  }
});

// --- mirrorWarnings: single-owner text formatting ------------------------------

test('mirrorWarnings appends prefixed lines after a blank-line separator', () => {
  const out = mirrorWarnings('body text', ['first', 'second']);
  assert.equal(out, 'body text\n\n⚠ first\n⚠ second');
});

test('mirrorWarnings returns text unchanged when there are no warnings', () => {
  assert.equal(mirrorWarnings('body', []), 'body');
  assert.equal(mirrorWarnings('body', undefined), 'body');
});

test('mirrorWarnings handles an empty base text', () => {
  assert.equal(mirrorWarnings('', ['note']), '⚠ note');
});

// --- detectVocabularyWarnings --------------------------------------------------
// Fires only at exactly zero and only under a pinned-vocabulary dimension (the
// handler-level control cases live in facet_breakdown.test.js). What is pinned
// here is ATTRIBUTION: the pinned dimension is the likeliest culprit, never the
// only one, and a caller who re-checks it, finds it live, and stops looking has
// been sent past the real stale value.

test('a zero under a pinned dimension also names the other filters in the call', () => {
  const [w] = detectVocabularyWarnings(
    { filters: { availability: ['Digitalisat (Volltext)'], scan_source: ['BSB'], library: ['x'] } },
    0,
  );
  assert.match(w, /narrowing by availability/, 'the pinned dimension still leads');
  assert.match(w, /scan_source, library/, 'the un-pinned filters must be named as suspects too');
  assert.match(w, /match facet values exactly/, 'must say why an abbreviated value empties a call');
});

test('a zero under a pinned dimension alone says nothing about other filters', () => {
  const [w] = detectVocabularyWarnings({ full_text_only: true }, 0);
  assert.match(w, /narrowing by full_text_only/);
  assert.doesNotMatch(w, /other values in this call/, 'there are none — do not invent suspects');
});

// The remedy follows who spelled the value. A caller-passed `availability` value
// can be re-read and retried; `object_type` keys and `full_text_only` are mapped
// by the server, so "retry with the facet's value" would be rejected by the
// schema (the facet reads `Einzelseite`, the filter takes `foldout`).
test('a caller-passed vocabulary value is re-read and retried', () => {
  const [w] = detectVocabularyWarnings({ filters: { availability: ['Volltext'] } }, 0);
  assert.match(w, /facet="availability"\) and retry/);
  assert.doesNotMatch(w, /mapped to stored values/);
});

test('a server-mapped value is compared against the facet, never retried', () => {
  for (const args of [{ filters: { object_type: ['foldout'] } }, { full_text_only: true }]) {
    const [w] = detectVocabularyWarnings(args, 0);
    assert.match(w, /mapped to stored values by this server/);
    assert.match(w, /drop that narrowing/);
    assert.doesNotMatch(w, /and retry/, 'the schema rejects any value but the keys');
  }
  const [w] = detectVocabularyWarnings({ full_text_only: true }, 0);
  assert.match(w, /facet="availability"/, 'full_text_only reads back through the availability facet');
});

// The same zero comes from a query that matches nothing, so the warning must not
// pin it on the filter alone.
test('a zero under a pinned dimension names an empty query as a cause too', () => {
  for (const args of [{ filters: { object_type: ['foldout'] } }, { filters: { availability: ['Volltext'] } }]) {
    const [w] = detectVocabularyWarnings(args, 0);
    assert.match(w, /Either nothing matches this query with this narrowing, or a value is stale/);
  }
});

// A valid filter that legitimately excludes everything (`Zürich` in image
// descriptions is all plates, so object_type "work" returns 0) leaves facet
// records under a label the server already maps. Only an unknown label is a
// rename; reading "any records" as stale would drop a filter that worked.
test('a mapped dimension is stale only on a label outside the server table', () => {
  const [w] = detectVocabularyWarnings({ filters: { object_type: ['work'] } }, 0);
  assert.match(w, /knows for object_type the labels Werk, Falttafel, Einzelseite, Band/,
    'the facet reads raw labels, so the table must be spelled out for every key, not just the filtered one');
  assert.match(w, /a label it does not know mean the mapping is stale/);
  assert.match(w, /other records mean the filter worked/);
  assert.match(w, /absent_records carry no object type/);
});

// The facet keeps every other narrowing, so `foldout` + full_text_only can leave
// it empty although the query alone matches: an empty facet is not "the query
// matches nothing".
test('an empty facet is read against the remaining narrowing, not the bare query', () => {
  const [w] = detectVocabularyWarnings({ filters: { object_type: ['foldout'] }, full_text_only: true }, 0);
  assert.match(w, /over the same query and filters/);
  assert.match(w, /none at all mean nothing matches the query with the remaining narrowing/);
  assert.match(w, /for full_text_only, an unknown full-text label/,
    'the availability facet always carries non-full-text labels, which are no sign of a rename');
});

test('stays silent on a non-zero total and on a zero without a filter', () => {
  assert.deepEqual(detectVocabularyWarnings({ filters: { availability: ['x'] } }, 1), []);
  assert.deepEqual(detectVocabularyWarnings({ filters: { language: ['German'] } }, 1), []);
  assert.deepEqual(detectVocabularyWarnings({ filters: {}, year_from: 1800 }, 0), []);
  assert.deepEqual(detectVocabularyWarnings({ exclude: { language: ['German'] } }, 0), [],
    'an unknown excluded value removes nothing, so it cannot cause the zero');
});

test('a zero under un-pinned filters alone names each one and sends the caller to its stored values', () => {
  const [w] = detectVocabularyWarnings({ filters: { language: ['German'], library: ['x'] } }, 0);
  assert.match(w, /narrowing by language, library\./);
  assert.match(w, /Either nothing matches this query with this narrowing, or a filter value is not one the index stores/);
  assert.match(w, /facet="language", facet="library"\) and retry/);
  assert.doesNotMatch(w, /parent_record/);
});

test('a zero under parent_record says which form of the id it takes', () => {
  for (const filters of [{ parent_record: ['id991'] }, { parent_record: ['id991'], object_type: ['volume'] }]) {
    const [w] = detectVocabularyWarnings({ filters }, 0);
    assert.match(w, /parent_record takes the bare digits/);
  }
});

// --- detectSameDimensionFacetWarnings ------------------------------------------
// The trap: RDV drops a dimension's own filter from its own aggregation, so the
// buckets count a wider population than query_total (faceting `language` under
// filters.language:["Latein"] still returns the full Deutsch bucket). Only that
// dimension's narrowing goes: the query still scopes the buckets, so the warning
// must not call them collection-wide.

test('fires when the faceted dimension is also filtered', () => {
  const w = detectSameDimensionFacetWarnings({ filters: { language: ['Latein'] } }, ['language']);
  assert.equal(w.length, 1);
  assert.match(w[0], /"language" is both filtered and aggregated/);
  assert.match(w[0], /inclusion-exclusion/, 'must name the recipe that does work');
  assert.match(w[0], /A \+ B - union/, 'must spell the arithmetic out');
  assert.match(w[0], /query_total/, 'must say which number is still trustworthy');
  assert.match(w[0], /your query/, 'must say the query still scopes the buckets');
});

// The wording this class of warning must never drift back to. "Collection-wide"
// reads as "your query was discarded too", which is false and expensive: a
// caller who believes it throws away buckets that are correctly query-scoped.
test('no same-dimension warning calls the buckets collection-wide', () => {
  const cases = [
    [{ filters: { language: ['Latein'] } }, ['language'], 'buckets'],
    [{ filters: { language: ['Latein'] } }, ['language'], 'axis'],
  ];
  for (const [args, dims, surface] of cases) {
    for (const w of detectSameDimensionFacetWarnings(args, dims, surface)) {
      assert.doesNotMatch(w, /collection-wide|whole collection/i, `${surface}: ${w}`);
    }
  }
});

// A year range narrows the year facet properly (its clause carries a family
// selector, which RDV does apply to the year aggregation), so it never clashes.
test('a year range is no clash, under the year facet or any other', () => {
  for (const args of [{ year_from: 1850 }, { year_to: 1900 }, { year_from: 1850, year_to: 1900 }]) {
    assert.deepEqual(detectSameDimensionFacetWarnings({ facet: 'year', ...args }, ['year']), []);
    assert.deepEqual(detectSameDimensionFacetWarnings(args, ['library']), []);
  }
});

test('stays silent when the filter names a DIFFERENT dimension', () => {
  // The cross-tab slice the skill recommends — this must not be warned about.
  assert.deepEqual(
    detectSameDimensionFacetWarnings({ filters: { library: ['Bern, UB Münstergasse'] } }, ['language']),
    [],
  );
});

test('checks both cross-tab axes and phrases the damage for a grid', () => {
  const args = { filters: { language: ['Latein'], genre: ['Hochschulschrift'] } };
  const w = detectSameDimensionFacetWarnings(args, ['language', 'genre'], 'axis');
  assert.equal(w.length, 2, 'one per clashing axis');
  assert.ok(w.every((x) => /lists your filter's own values instead of discovered ones, and its per-row totals are omitted rather than shipped un-narrowed/.test(x)), 'must match what the shaper does');
  assert.ok(w.every((x) => /same_dimension_filter: true/.test(x)), 'point at the structured marker');
  assert.ok(w.every((x) => /CELLS are still correct/.test(x)), 'the grid interior stays exact — say so');
  assert.ok(w.every((x) => !/as if filters\.|not the intersection you asked for/.test(x)),
    'an axis ships the filter\'s own values, so the un-narrowed-distribution claim would be false');
  const [b] = detectSameDimensionFacetWarnings({ filters: { language: ['Latein'] } }, ['language']);
  assert.match(b, /as if filters\.language were unset/);
  assert.match(b, /not the intersection you asked for/);
});

test('full_text_only clashes with the availability dimension only', () => {
  const w = detectSameDimensionFacetWarnings({ full_text_only: true }, ['availability']);
  assert.equal(w.length, 1);
  assert.match(w[0], /full_text_only/);
  assert.match(w[0], /both filtered and aggregated/);
  assert.doesNotMatch(w[0], /filters\.availability were unset/);
  assert.deepEqual(detectSameDimensionFacetWarnings({ full_text_only: true }, ['language']), []);
  assert.deepEqual(detectSameDimensionFacetWarnings({ full_text_only: false }, ['availability']), []);
});

test('full_text_only on an availability axis does not claim the axis lists the filter\'s values', () => {
  const [w] = detectSameDimensionFacetWarnings({ full_text_only: true }, ['availability'], 'axis');
  assert.match(w, /full_text_only/);
  assert.doesNotMatch(w, /lists your filter's own values/);
  assert.match(w, /per-row totals are omitted/);
});

test('an explicit availability filter keeps the filters wording even with full_text_only', () => {
  const [w] = detectSameDimensionFacetWarnings(
    { full_text_only: true, filters: { availability: ['Volltext'] } }, ['availability']);
  assert.match(w, /as if filters\.availability were unset/);
});

test('tolerates a missing or empty filters object', () => {
  for (const args of [{}, undefined, { filters: null }, { filters: { language: [] } }]) {
    assert.deepEqual(detectSameDimensionFacetWarnings(args, ['language']), []);
  }
  assert.deepEqual(detectSameDimensionFacetWarnings({ filters: { language: ['x'] } }, []), []);
});

test('throws on an unknown surface rather than defaulting to the wrong phrasing', () => {
  // A silent fallback to `buckets` would tell a cross-tab caller to trust
  // query_total — a field that response does not carry.
  assert.throws(
    () => detectSameDimensionFacetWarnings({ filters: { language: ['x'] } }, ['language'], 'grid'),
    TypeError,
  );
});

// --- withWarnings: uniform applier ---------------------------------------------

test('withWarnings attaches structured.warnings and mirrors text', () => {
  const shaped = { structured: { total: 3 }, text: 'Found 3.' };
  const out = withWarnings(shaped, ['note']);
  assert.deepEqual(out.structured, { total: 3, warnings: ['note'] });
  assert.equal(out.text, 'Found 3.\n\n⚠ note');
});

test('withWarnings is a no-op when there are no warnings', () => {
  const shaped = { structured: { total: 3 }, text: 'Found 3.' };
  assert.deepEqual(withWarnings(shaped, []), shaped);
  assert.deepEqual(withWarnings(shaped, undefined), shaped);
});

test('withWarnings does not mutate the input structured object', () => {
  const shaped = { structured: { total: 3 }, text: 'x' };
  withWarnings(shaped, ['w']);
  assert.equal('warnings' in shaped.structured, false, 'input must be left untouched');
});

// --- output-schema contract ----------------------------------------------------

test('each query tool output schema accepts a warnings array', () => {
  assert.doesNotThrow(() => searchOutput.parse({
    total: 0, page: 1, page_size: 10, sort: 'relevance', returned: 0, has_more: false, next_page: null,
    results: [], warnings: ['w'],
  }));
  assert.doesNotThrow(() => facetOutput.parse({
    facet: 'library', query: 'x', scope: 'all', full_text_only: false,
    distinct_values: null, matching_records: null, absent_records: null, query_total: null, coverage_pct: null,
    multi_valued: false, same_dimension_filter: false, returned: 0, others_count: 0, values: [], warnings: ['w'],
  }));
  assert.doesNotThrow(() => autocompleteOutput.parse({
    query: 'x', scope: 'all', full_text_only: false, exact_term_records: null,
    suggestions: {}, warnings: ['w'],
  }));
});

// --- detectSpellingWarnings ----------------------------------------------------

const SPELLING_WARNING = 'No records for this single word, which is not proof of absence: the index does no spelling normalisation. If this is a German word: books of before 1900 often spell it differently (Thal for Tal, Arzney for Arznei, Gefängniß for Gefängnis). OR the period spellings (sgbr_guide topic historic_spelling) before concluding the collection lacks it. If that finds little, sgbr_spelling_variants (for German, or with word_language for French, Latin, Italian or English; no other language) looks for further spellings.';
const SPELLING_HINT = 'Period spellings may find more records. If this is a German word: books of before 1900 spell many words differently. Search again with the period spellings you know OR-ed in. For a thorough search, sgbr_spelling_variants (for German, or with word_language for French, Latin, Italian or English; no other language) then finds further ones. Skip both if the user has asked for the modern word alone.';

// Lawine and Hebamme are not in the word list, Heirat and Zeugnis are.
test('a zero for one bare word warns in every spelling-relevant scope', () => {
  for (const scope of ['all', 'fulltext', 'title', 'subject']) {
    assert.deepEqual(detectSpellingWarnings({ query: 'Lawine', scope }, 0), [SPELLING_WARNING], scope);
  }
  assert.deepEqual(detectSpellingWarnings({ query: ' Hebamme ', scope: 'all' }, 0), [SPELLING_WARNING]);
});

test('a narrowed zero for one bare word still warns', () => {
  const args = { query: 'Lawine', scope: 'all', full_text_only: true, year_from: 1750, filters: { language: ['Deutsch'] } };
  assert.deepEqual(detectSpellingWarnings(args, 0), [SPELLING_WARNING]);
  assert.deepEqual(detectSpellingWarnings({ ...args, filters: { language: ['Deutsch', 'Latein'] } }, 0), [SPELLING_WARNING]);
});

test('excluding only a variety of German leaves the advice in place', () => {
  const args = { query: 'Lawine', scope: 'all', exclude: { language: ['Niederdeutsch'] } };
  assert.deepEqual(detectSpellingWarnings(args, 0), [SPELLING_WARNING]);
  assert.deepEqual(detectSpellingWarnings(args, 3), [SPELLING_HINT]);
});

test('a zero in a search that cannot reach German gets no German spelling advice', () => {
  const base = { query: 'temps', scope: 'all' };
  for (const args of [
    { ...base, filters: { language: ['Französisch'] } }, { ...base, filters: { language: ['Französisch', 'Latein'] } },
    { ...base, exclude: { language: ['Deutsch'] } },
  ]) assert.deepEqual(detectSpellingWarnings(args, 0), [], JSON.stringify(args));
});

test('one bare word with hits gets the hint while the search can reach German before 1850', () => {
  const base = { query: 'Lawine', scope: 'all' };
  for (const args of [
    base, { ...base, scope: 'title' }, { ...base, year_from: 1849 },
    { ...base, filters: { language: ['Deutsch', 'Schweizerdeutsch'] } }, { ...base, filters: { genre: ['x'] } },
    { ...base, exclude: { language: ['Latein'] } },
  ]) assert.deepEqual(detectSpellingWarnings(args, 3), [SPELLING_HINT], JSON.stringify(args));
  for (const args of [
    { ...base, scope: 'author' }, { ...base, year_from: 1850 }, { ...base, query: 'Lawine Basel' },
    { ...base, query: 'Lawine|Lauwine' }, { ...base, query: '' },
    { ...base, filters: { language: ['Französisch'] } }, { ...base, filters: { language: ['Deutsch', 'Latein'] } },
    { ...base, exclude: { language: ['Deutsch'] } },
  ]) assert.deepEqual(detectSpellingWarnings(args, 3), [], JSON.stringify(args));
});

test('a word the list knows gets a ready query with its printed spellings', () => {
  const base = { query: ' Heirat ', scope: 'all' };
  assert.deepEqual(detectSpellingWarnings(base, 3), [
    'Period spellings may find more records. If this is a German word: books of 1700–1899 also print it as in: Heirat|Heirath|Heyrath|Heurath — search again with that query, leaving out any form with another meaning; for a thorough search, sgbr_spelling_variants (for German, or with word_language for French, Latin, Italian or English; no other language) then finds further ones. Skip both if the user has asked for the modern word alone.',
  ]);
  assert.deepEqual(detectSpellingWarnings(base, 0), [
    'No records for this single word, which is not proof of absence: the index does no spelling normalisation. If this is a German word: books of 1700–1899 also print it as in: Heirat|Heirath|Heyrath|Heurath — search with that query, leaving out any form with another meaning, before concluding the collection lacks it. If that finds little, sgbr_spelling_variants (for German, or with word_language for French, Latin, Italian or English; no other language) looks for further spellings.',
  ]);
  assert.deepEqual(detectSpellingWarnings({ ...base, year_from: 1850 }, 3), []);
  assert.deepEqual(detectSpellingWarnings({ ...base, filters: { language: ['Französisch'] } }, 0), []);
});

test('the ready query has six printed spellings at most, and none that only a rule makes', () => {
  const queryFor = (query) => /as in: (\S+) /.exec(detectSpellingWarnings({ query, scope: 'all' }, 3)[0])[1].split('|');
  assert.equal(queryFor('Erkenntnis').filter((f) => !f.includes('ſ')).length, 7);
  assert.ok(!queryFor('Masse').includes('Maße'));
  assert.ok(!queryFor('Heirat').includes('Heyrat'));
  assert.equal(queryFor('Strasse')[1], 'Straße');
});

test('the ready query has one form with the long s, where full text is searched', () => {
  const longS = (query, scope) => /as in: (\S+) /.exec(detectSpellingWarnings({ query, scope }, 3)[0])[1].split('|').filter((f) => f.includes('ſ'));
  for (const scope of ['all', 'fulltext']) assert.deepEqual(longS('Wissenschaft', scope), ['Wiſſenſchaft'], scope);
  for (const scope of ['title', 'subject']) assert.deepEqual(longS('Wissenschaft', scope), [], scope);
  assert.deepEqual(longS('Heirat', 'all'), []);
});

test('a word the list does not know still gets its form with the long s, where full text is searched', () => {
  const advice = ' Some full text keeps the printed long s (ſ), which a search with s misses, so OR that form in too: Gesundheit|Geſundheit.';
  for (const total of [3, 0]) {
    for (const scope of ['all', 'fulltext']) assert.ok(detectSpellingWarnings({ query: 'Gesundheit', scope }, total)[0].includes(advice), `${scope} ${total}`);
    for (const scope of ['title', 'subject']) assert.doesNotMatch(detectSpellingWarnings({ query: 'Gesundheit', scope }, total)[0], /ſ/, scope);
  }
  // An s that begins a capitalised word or ends any was never printed long.
  assert.deepEqual(detectSpellingWarnings({ query: 'Sommerhaus', scope: 'all' }, 3), [SPELLING_HINT]);
});

const queryIn = (args, total = 3) => /Search again with: ([^\s.]+)/.exec(detectSpellingWarnings(args, total)[0] ?? '')?.[1];

test('a French or Latin word with a long s gets both readings of it, by the filter or by the lists', () => {
  const scope = 'all';
  assert.deepEqual(detectSpellingWarnings({ query: 'possessio', scope, filters: { language: ['Latein'] } }, 3), [
    'If this is a Latin word: in books of before about 1820 the full text mostly has its long s as f or ſ, which a search with s misses. Search again with: possessio|poffeffio|poſſeſſio (the f is a misreading: quote the word with s). For a thorough search, sgbr_spelling_variants with word_language "la" then finds its endings and period spellings. Skip both if the user has asked for this spelling alone.',
  ]);
  assert.equal(queryIn({ query: 'possessio', scope }), 'possessio|poffeffio|poſſeſſio', 'no filter');
  // Neither has an old spelling.
  for (const query of ['raison', 'maisons']) assert.match(detectSpellingWarnings({ query, scope }, 3)[0], /^If this is a French word/, query);
  assert.equal(queryIn({ query: 'possessio', scope, year_from: 1700 }, 0), 'possessio|poffeffio|poſſeſſio', 'no records');
  assert.equal(queryIn({ query: 'raison', scope: 'fulltext', filters: { language: ['Französisch'] } }), 'raison|raifon|raiſon');
  assert.equal(queryIn({ query: 'raison', scope, filters: { language: ['Französisch', 'Latein'] } }), 'raison|raifon|raiſon');
  assert.equal(queryIn({ query: 'Status', scope, filters: { language: ['Latein'] } }), 'Status|Ftatus|ſtatus', 'an initial S too');
  assert.equal(queryIn({ query: 'quaestio', scope, filters: { language: ['Latein'] } }), 'quaestio|quæstio|quaeftio|quæftio|quaeſtio|quæſtio');
});

test('without a filter, a word of the Latin list may be Italian, and the tool takes either', () => {
  const hint = (args) => detectSpellingWarnings({ query: 'storia', scope: 'all', ...args }, 3)[0];
  assert.match(hint({}), /^If this is a Latin or Italian word: .*storia\|ftoria\|ſtoria.*For a thorough search, sgbr_spelling_variants with word_language "la" or "it"/);
  assert.match(hint({ filters: { language: ['Latein'] } }), /^If this is a Latin word: .*For a thorough search, sgbr/);
  assert.match(detectSpellingWarnings({ query: 'maisons', scope: 'all' }, 3)[0], /^If this is a French word/);
});

test('an English or Italian word outside the lists is advised as German only on condition', () => {
  for (const query of ['history', 'chiesa', 'honour']) {
    for (const total of [3, 0]) {
      const [w] = detectSpellingWarnings({ query, scope: 'all' }, total);
      assert.match(w, /If this is a German word: /, query);
      assert.match(w, /sgbr_spelling_variants \(for German, or with word_language for French, Latin, Italian or English; no other language\)/, query);
    }
  }
});

test('a French word that takes an elided article gets those forms, at any date and beside the long s', () => {
  const French = { scope: 'all', filters: { language: ['Französisch'] } };
  assert.deepEqual(detectSpellingWarnings({ ...French, query: 'horlogerie', year_from: 1850 }, 3), [
    'If this is a French word: full text keeps the word together with an elided article (l\'horlogerie), which a search for the bare word misses. Search again with: horlogerie|l\'horlogerie|d\'horlogerie. For a thorough search, sgbr_spelling_variants with word_language "fr" then finds its endings and period spellings. Skip both if the user has asked for this spelling alone.',
  ]);
  assert.equal(queryIn({ query: 'agriculture', scope: 'fulltext' }), "agriculture|l'agriculture|d'agriculture", 'no filter');
  const both = detectSpellingWarnings({ ...French, query: 'histoire' }, 3);
  assert.equal(both.length, 1);
  assert.equal(queryIn({ ...French, query: 'histoire' }), "histoire|hiftoire|hiſtoire|l'histoire|d'histoire|l'hiftoire|d'hiftoire|l'hiſtoire|d'hiſtoire");
  assert.equal(queryIn({ ...French, query: 'histoire', year_from: 1820 }), "histoire|l'histoire|d'histoire");
  for (const args of [{ ...French, query: 'horlogerie', scope: 'title' }, { ...French, query: 'maison', year_from: 1820 }]) {
    assert.deepEqual(detectSpellingWarnings(args, 3), [], JSON.stringify(args));
  }
  for (const query of ['Ordnung', 'Organ', 'Industrie', 'Harmonie', 'ecclesia']) {
    assert.doesNotMatch(detectSpellingWarnings({ query, scope: 'all' }, 3)[0], /l'/, query);
  }
});

test('a search filtered to Italian gets the long s and the forms with an article or preposition', () => {
  const Italian = { scope: 'all', filters: { language: ['Italienisch'] } };
  assert.equal(queryIn({ ...Italian, query: 'chiesa' }), 'chiesa|chiefa|chieſa');
  assert.equal(queryIn({ ...Italian, query: 'arte', year_from: 1850 }), "arte|l'arte|d'arte|un'arte|dell'arte|all'arte|dall'arte|nell'arte|sull'arte");
  const [hint] = detectSpellingWarnings({ ...Italian, query: 'isola' }, 3);
  assert.match(hint, /^If this is an Italian word: .*l'isola.*word_language "it"/);
  assert.deepEqual(detectSpellingWarnings({ ...Italian, query: 'arte', scope: 'title' }, 3), []);
});

test('no f-form that is a word of its own, or too short, is put in the query', () => {
  const French = { scope: 'all', filters: { language: ['Französisch'] } };
  assert.equal(queryIn({ ...French, query: 'sorte' }), 'sorte|ſorte');
  assert.equal(queryIn({ ...French, query: 'sang' }), 'sang|ſang');
  // Forte is a Latin word as well: one of the two languages is enough.
  assert.equal(queryIn({ ...French, query: 'sorte', filters: { language: ['Latein', 'Französisch'] } }), 'sorte|ſorte');
  for (const query of ['Reise', 'Haus', 'Statue', 'Gesundheit', 'Post', 'Saison']) assert.doesNotMatch(detectSpellingWarnings({ query, scope: 'all' }, 3)[0], /Reife|this is a (French|Latin)/, query);
});

test('the French and Latin hint stays away where the long s does not matter', () => {
  const base = { query: 'raison', scope: 'all', filters: { language: ['Französisch'] } };
  for (const args of [
    { ...base, year_from: 1820 }, { ...base, scope: 'title' }, { ...base, query: 'temps' }, { ...base, query: 'raison|raifon' },
    { ...base, filters: { language: ['Englisch'] } }, { ...base, filters: { language: ['Französisch', 'Englisch'] } },
    { ...base, query: 'virtù', filters: { language: ['Italienisch'] } },
  ]) assert.deepEqual(detectSpellingWarnings(args, 3), [], JSON.stringify(args));
  assert.ok(queryIn({ ...base, year_from: 1819 }));
  assert.doesNotMatch(detectSpellingWarnings({ query: 'possessio', scope: 'all', exclude: { language: ['Latein'] } }, 3)[0], /this is a Latin/);
});

test('a short word gets no spelling that only a few texts print', () => {
  // Goht is geht, and siehn is sehen: three or four texts, and no better form.
  for (const query of ['Gott', 'Sinn']) assert.deepEqual(detectSpellingWarnings({ query, scope: 'all' }, 3), [SPELLING_HINT], query);
  assert.match(detectSpellingWarnings({ query: 'Tal', scope: 'all' }, 3)[0], /as in: Tal\|Thal/);
});

test('no spelling warning on a zero for anything but a single bare word', () => {
  const none = [
    [{ query: 'Heirat Basel', scope: 'all' }, 0],
    [{ query: 'Heirat|Heirath', scope: 'all' }, 0],
    [{ query: '"Heirat"', scope: 'all' }, 0],
    [{ query: 'Heirat*', scope: 'all' }, 0],
    [{ query: '-Heirat', scope: 'all' }, 0],
    [{ query: 'Heirat', scope: 'identifier' }, 0],
    [{ query: 'Heirat', scope: 'author' }, 0],
    [{ query: '', scope: 'all' }, 0],
    [{ query: 'H', scope: 'all' }, 0],
  ];
  for (const [args, total] of none) {
    assert.deepEqual(detectSpellingWarnings(args, total), [], JSON.stringify(args));
  }
});
