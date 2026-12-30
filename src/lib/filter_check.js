// Finds filter and exclude values no record carries. The backend answers such a value
// with an ordinary result: a filter value adds nothing, an excluded one removes nothing.

import { SEARCH_QUERY } from '../graphql/operations.js';
import { graphqlRequest } from '../graphql/client.js';
import { buildSearchVariables } from '../search/compiler.js';
import { authFingerprint } from './auth.js';
import { isAbort, mapPool } from './async.js';
import { createAsyncCache } from './cache.js';
import {
  COUNT_PAGE_SIZE, FACET_DIMENSIONS, FILTER_CHECK_CACHE_MAX, FILTER_CHECK_CACHE_TTL_MS, FILTER_CHECK_CONCURRENCY,
  FILTER_CHECK_MAX_VALUES, FILTER_CHECK_TIMEOUT_MS,
} from '../config.js';

const known = createAsyncCache({ max: FILTER_CHECK_CACHE_MAX, ttlMs: FILTER_CHECK_CACHE_TTL_MS });

// Counted over the whole index, never within the query: a stored value that happens to
// match nothing here is not a wrong one. Nor against the facet list, which is cut at its
// size cap.
const isStored = (dim, value, signal) => known.fetchCached(
  JSON.stringify([authFingerprint(), dim, value]),
  async (sig) => {
    // No highlights, so the request never equals a caller's own one-hit search: the
    // response cache would join the two, and that search would fail on this one's limits.
    const vars = { ...buildSearchVariables({ filters: { [dim]: [value] }, pageSize: COUNT_PAGE_SIZE }), highlights: [] };
    const data = await graphqlRequest(SEARCH_QUERY, vars, { signal: sig, timeoutMs: FILTER_CHECK_TIMEOUT_MS, maxRetries: 0 });
    const total = data?.search?.totalCount;
    if (typeof total !== 'number') throw new Error('The search returned no total.');
    return total > 0;
  },
  { signal },
);

/**
 * `total` is the result's own count, or null where the tool has none. Only values that
 * could be hiding are checked: with records found, a dimension's single filter value is
 * proven by them. A mapped dimension (object_type) admits only known keys.
 *
 * Returns `{ filters, exclude, emptied, complete }`: the unknown values as
 * `{ dim, value }` lists, whether they alone explain a zero (every value of some filter
 * is unknown), and whether every filter value was checked. Best-effort: a failed or
 * oversized check reports nothing and leaves `complete` false.
 */
export async function checkFilterValues({ filters = {}, exclude = {} }, total, { signal } = {}) {
  const entriesOf = (map, kind) => Object.entries(map ?? {})
    .filter(([dim, values]) => values?.length && !FACET_DIMENSIONS[dim].valueMap
      && (kind === 'exclude' || !(total > 0) || values.length > 1))
    .flatMap(([dim, values]) => [...new Set(values)].map((value) => ({ kind, dim, value })));
  const entries = [...entriesOf(filters, 'filters'), ...entriesOf(exclude, 'exclude')];
  const result = { filters: [], exclude: [], emptied: false, complete: entries.length <= FILTER_CHECK_MAX_VALUES };
  if (!result.complete) return result;
  await mapPool(entries, FILTER_CHECK_CONCURRENCY, async ({ kind, dim, value }) => {
    try {
      if (!(await isStored(dim, value, signal))) result[kind].push({ dim, value });
    } catch (err) {
      if (isAbort(err, signal)) throw err;
      result.complete = false;
    }
  });
  result.emptied = Object.entries(filters ?? {}).some(([dim, values]) => values?.length
    && values.every((value) => result.filters.some((u) => u.dim === dim && u.value === value)));
  return result;
}
