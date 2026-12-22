// A null argument read as "not given" (src/server.js), over a real client, since the strip runs
// inside the SDK's validation, which captureHandler skips.
//
// How it could fail:
// - an optional argument sent as null is refused, or does not take its default
// - a null inside a nested object (filters, exclude) is refused, or counts as a filter
// - a null inside a value array is accepted
// - the strip lets an own __proto__ key in exclude past its refusal
// (That the strip leaves tools/list unchanged is guarded by docs.test.js and footprint.test.js.)

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PAGE_SIZE } from '../src/config.js';
import { withClient } from './helpers.js';
import { makeRouter, startStubServer, searchPayload } from './stub-backend.js';

let backend;
before(async () => {
  backend = await startStubServer(makeRouter({ graphql: { Search: { search: searchPayload([], { totalCount: 0 }) } } }));
});
after(async () => { await backend?.close(); });

const run = (fn) => withClient('null-args', fn, { env: backend.env });
const text = (res) => res.content.map((c) => c.text).join('\n');

test('an optional argument sent as null takes its default', async () => {
  await run(async (client) => {
    const guide = await client.callTool({ name: 'sgbr_guide', arguments: { topic: null } });
    assert.equal(guide.isError, undefined, text(guide));

    const search = await client.callTool({ name: 'sgbr_search', arguments: { query: 'Basel', page_size: null, filters: null, exclude: null } });
    assert.equal(search.isError, undefined, text(search));
    assert.equal(search.structuredContent.page_size, DEFAULT_PAGE_SIZE);

    // Hyphenated, so that the child process does not ask the outside dictionaries.
    const spelling = await client.callTool({ name: 'sgbr_spelling_variants', arguments: { term: 'Weh-Mutter', language: null, max_forms: null } });
    assert.equal(spelling.isError, undefined, text(spelling));
    assert.equal(spelling.structuredContent.applied.language, null);
  });
});

test('a null inside filters or exclude is no filter; a null inside a value list is refused', async () => {
  await run(async (client) => {
    const absent = await client.callTool({ name: 'sgbr_search', arguments: { query: 'Basel', filters: { language: null }, exclude: { language: null } } });
    assert.equal(absent.isError, undefined, text(absent));
    assert.equal(absent.structuredContent.applied_filters, undefined, JSON.stringify(absent.structuredContent));

    for (const key of ['filters', 'exclude']) {
      const listed = await client.callTool({ name: 'sgbr_search', arguments: { query: 'Basel', [key]: { language: ['de', null] } } });
      assert.equal(listed.isError, true, `${key}: ${text(listed)}`);
    }
  });
});

test('an own __proto__ key in exclude is still refused beside a null sibling', async () => {
  await run(async (client) => {
    const res = await client.callTool({ name: 'sgbr_search', arguments: { query: 'Basel', exclude: JSON.parse('{"__proto__": ["x"], "language": null}') } });
    assert.equal(res.isError, true, text(res));
  });
});
