// Offline shape tests for the shared filters/year schema (src/tools/filter-schema.js).
// This module had no direct test coverage: it is declarative and registry-driven,
// so the contract to pin is structural — the surface tracks FILTER_DIMENSIONS,
// stays `.strict()`, enum-constrains valueMap dimensions, and rejects empties.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withClient } from './helpers.js';
import {
  filtersSchema, excludeSchema, yearSchema, enrichmentDims, assertRanges, rangeInputs,
} from '../src/tools/filter-schema.js';
import { RANGE_KEYS } from '../src/config.js';
import { FILTER_DIMENSIONS, FACET_DIMENSIONS, MAX_FILTER_VALUES_PER_DIMENSION } from '../src/config.js';

test('filtersSchema exposes exactly one optional property per FILTER_DIMENSIONS entry', () => {
  const keys = Object.keys(filtersSchema.shape).sort();
  assert.deepEqual(keys, [...FILTER_DIMENSIONS].sort());
});

test('filtersSchema is strict — an unknown dimension is rejected', () => {
  assert.equal(filtersSchema.safeParse({ not_a_dimension: ['x'] }).success, false);
});

test('filtersSchema accepts a non-empty string-array value and rejects an empty array', () => {
  assert.equal(filtersSchema.safeParse({ library: ['Bern, UB'] }).success, true);
  assert.equal(filtersSchema.safeParse({ library: [] }).success, false,
    'an empty value array is not a valid narrowing');
  assert.equal(filtersSchema.safeParse({}).success, true, 'no narrowing at all is valid');
});

test('filtersSchema refuses an empty value and one over 200 characters', () => {
  assert.equal(filtersSchema.safeParse({ library: [''] }).success, false, 'an empty value matches the whole corpus');
  assert.equal(filtersSchema.safeParse({ library: ['x'.repeat(201)] }).success, false);
  assert.equal(filtersSchema.safeParse({ library: ['x'.repeat(200)] }).success, true, 'exactly 200 is valid');
});

// The limits are a refine, which leaves no trace in the listed JSON Schema, so prove the
// SDK runs it: each call must come back refused by validation. The backend is a closed
// port, so a call that slipped through fails without reaching the library.
test('the server refuses empty filter and exclude values before any request', async () => {
  const env = { SGBR_GRAPHQL_ENDPOINT: 'http://127.0.0.1:9/graphql' };
  await withClient('ub-sgbr-filter-limits', async (client) => {
    for (const narrowing of [
      { filters: { library: [] } }, { filters: { library: [''] } },
      { exclude: { library: [] } }, { exclude: { library: [''] } },
    ]) {
      const res = await client.callTool({ name: 'sgbr_search', arguments: { query: 'Basel', ...narrowing } });
      assert.equal(res.isError, true, `not refused: ${JSON.stringify(narrowing)}`);
      assert.match(res.content[0].text, /Give at least one value|Each value must be/, res.content[0].text);
    }
  }, { env });
});

test('excludeSchema takes every filter dimension and refuses unknown or empty ones', () => {
  for (const dim of FILTER_DIMENSIONS) {
    const value = FACET_DIMENSIONS[dim].valueMap ? Object.keys(FACET_DIMENSIONS[dim].valueMap)[0] : 'x';
    assert.equal(excludeSchema.safeParse({ [dim]: [value] }).success, true, dim);
  }
  assert.equal(excludeSchema.safeParse({ not_a_dimension: ['x'] }).success, false);
  assert.equal(excludeSchema.safeParse({ library: [] }).success, false);
  assert.equal(excludeSchema.safeParse({ library: [''] }).success, false);
  assert.equal(excludeSchema.safeParse(undefined).success, true, 'exclude is optional');
});

test('excludeSchema takes only friendly keys for a valueMap dimension, naming them on refusal', () => {
  const keys = Object.keys(FACET_DIMENSIONS.object_type.valueMap);
  const raw = FACET_DIMENSIONS.object_type.valueMap.volume[0]; // the facet's label, e.g. "Band"
  const res = excludeSchema.safeParse({ object_type: [raw] });
  assert.equal(res.success, false);
  assert.match(res.error.issues[0].message, new RegExp(keys.join(', ')));
});

// exclude has no per-key enum, so this sentence is the model's only list of the keys:
// without it, models copied the facets' raw labels (Band, Einzelseite) into exclude.
test("exclude's description names every friendly key of each valueMap dimension", () => {
  for (const dim of FILTER_DIMENSIONS.filter((d) => FACET_DIMENSIONS[d].valueMap)) {
    for (const key of Object.keys(FACET_DIMENSIONS[dim].valueMap)) {
      assert.match(excludeSchema.description, new RegExp(`${dim} takes only the friendly keys[^.]*\\b${key}\\b`), `${dim}: ${key}`);
    }
  }
});

// zod's record parse drops this key silently, which would run the call unexcluded.
test('excludeSchema refuses an own __proto__ key', () => {
  assert.equal(excludeSchema.safeParse(JSON.parse('{"__proto__":["x"]}')).success, false);
  assert.equal(excludeSchema.safeParse(JSON.parse('{"__proto__":["x"],"library":["B"]}')).success, false);
});

test('a valueMap dimension (object_type) is enum-constrained to its friendly keys', () => {
  const validKey = Object.keys(FACET_DIMENSIONS.object_type.valueMap)[0];
  assert.equal(filtersSchema.safeParse({ object_type: [validKey] }).success, true);
  assert.equal(filtersSchema.safeParse({ object_type: ['not-a-real-object-type'] }).success, false);
});

test('yearSchema bounds the corpus-wide range and requires an integer', () => {
  assert.equal(yearSchema.safeParse(1800).success, true);
  assert.equal(yearSchema.safeParse(999).success, false);
  assert.equal(yearSchema.safeParse(2101).success, false);
  assert.equal(yearSchema.safeParse(1800.5).success, false);
});

test('filtersSchema caps the number of values per dimension', () => {
  const atCap = Array.from({ length: MAX_FILTER_VALUES_PER_DIMENSION }, (_, i) => `value ${i}`);
  assert.equal(filtersSchema.safeParse({ library: atCap }).success, true, 'exactly at the cap is valid');
  assert.equal(filtersSchema.safeParse({ library: [...atCap, 'one too many'] }).success, false,
    'one value over the cap is rejected');
});

test('assertRanges rejects an inverted range and allows valid/equal/open-ended bounds', () => {
  // Inverted ranges reach the backend as an ES range whose start > end, which
  // 400s with an opaque "all shards failed" — the guard must fire first.
  assert.throws(() => assertRanges({ year_from: 1900, year_to: 1800 }), /year_from.*exceeds.*year_to/);
  assert.doesNotThrow(() => assertRanges({ year_from: 1800, year_to: 1900 }));
  assert.doesNotThrow(() => assertRanges({ year_from: 1850, year_to: 1850 }), 'a single-year range is valid');
  assert.doesNotThrow(() => assertRanges({ year_from: 1850 }), 'open-ended above');
  assert.doesNotThrow(() => assertRanges({ year_to: 1850 }), 'open-ended below');
  assert.doesNotThrow(() => assertRanges({}));
  assert.doesNotThrow(() => assertRanges());
  assert.throws(() => assertRanges({ pages_min: 300, pages_max: 100 }), /pages_min.*exceeds.*pages_max/);
  assert.doesNotThrow(() => assertRanges({ pages_min: 100, pages_max: 100 }));
});

test('enrichmentDims flags the machine-derived dimensions and not the catalogued ones', () => {
  assert.ok(enrichmentDims.includes('subject_area'));
  assert.ok(enrichmentDims.includes('topic'));
  assert.ok(!enrichmentDims.includes('library'), 'library is catalogued, not an enrichment');
});

// The compiler and the echo iterate RANGE_FILTERS while the input schema is
// written out by hand; a key in one but not the other is validated-but-never-sent
// (or sent-but-never-accepted), so pin the pairing.
test('rangeInputs declares exactly the RANGE_FILTERS bounds', () => {
  assert.deepEqual(Object.keys(rangeInputs).sort(), [...RANGE_KEYS].sort());
});

test('a filter dimension given at the top level is refused with the place it belongs; other keys keep the plain message', async () => {
  await withClient('misplaced-filter', async (client) => {
    const error = async (name, args) => {
      const res = await client.callTool({ name, arguments: args });
      assert.equal(res.isError, true, name);
      return res.content[0].text;
    };
    for (const [name, args] of [
      ['sgbr_search', {}],
      ['sgbr_facet_values', { facet: 'year' }],
      ['sgbr_facet_breakdown', { facet: 'library', breakdown: 'genre' }],
    ]) {
      const text = await error(name, { ...args, query: 'Lawine', language: ['Deutsch'] });
      assert.match(text, /Put `language` inside `filters`, e\.g\. \{"filters": \{"language": \["<value>"\]\}\}\./, name);
      assert.doesNotMatch(text, /Unrecognized/, name);
    }
    assert.match(
      await error('sgbr_search', { query: 'Lawine', genre: ['Karte'], library: ['x'], colour: 'red' }),
      /Put `genre`, `library` inside `filters`.* Unrecognized: "colour"\./,
    );
    assert.match(await error('sgbr_search', { query: 'Lawine', colour: 'red' }), /Unrecognized key: "colour"/);
  });
});
