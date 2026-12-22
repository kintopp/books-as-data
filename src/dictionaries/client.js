// Looks one German word up in an outside dictionary service, for sgbr_spelling_variants.
// Returns headwords and entry links only, never article text. These are not library
// hosts: they get the word and nothing else, so no auth headers here.

import {
  SPELLING_SOURCE_TIMEOUT_MS, SPELLING_SOURCE_MAX_BYTES, SPELLING_SOURCE_CACHE_MAX, SPELLING_SOURCE_CACHE_TTL_MS,
} from '../config.js';
import { createAsyncCache } from '../lib/cache.js';
import { fetchWithRetry, readCapped } from '../lib/http.js';

export class DictionaryError extends Error {
  constructor(message, { status } = {}) {
    super(message);
    this.name = 'DictionaryError';
    this.status = status;
  }
}

const cache = createAsyncCache({ max: SPELLING_SOURCE_CACHE_MAX, ttlMs: SPELLING_SOURCE_CACHE_TTL_MS });

// The full-text lookup answers with the headwords whose article mentions the term.
const woerterbuchnetz = (label, dictionary) => ({
  label,
  url: (term) => `https://api.woerterbuchnetz.de/open-api/dictionaries/${dictionary}/fulltext/${encodeURIComponent(term.toLowerCase())}`,
  rows: (json) => json?.result_set,
  entry: (r) => ({ lemma: r?.lemma, url: r?.wbnetzlink }),
});

const SOURCES = {
  idiotikon: {
    label: 'Idiotikon',
    url: (term) => `https://digital.idiotikon.ch/api/lemmalist?query=${encodeURIComponent(term)}`,
    rows: (json) => json,
    entry: (r) => ({ lemma: r?.lemmaSimple, url: r?.url }),
  },
  adelung: woerterbuchnetz('Adelung', 'Adelung'),
  campe: woerterbuchnetz('Campe', 'Campe'),
};

export const DICTIONARY_NAMES = Object.freeze(Object.keys(SOURCES));

// The link is shown to the user, so only the dictionaries' own https pages pass.
const LINK_HOSTS = new Set(['digital.idiotikon.ch', 'woerterbuchnetz.de']);
function safeLink(raw) {
  const url = typeof raw === 'string' ? URL.parse(raw) : null;
  return url?.protocol === 'https:' && LINK_HOSTS.has(url.host) ? url.href : null;
}

/**
 * The entries `source` lists for `term` (cached), in reply order.
 * @param {'idiotikon'|'adelung'|'campe'} source
 * @param {string} term
 * @param {{signal?: AbortSignal, onRequest?: () => void}} [opts]  `onRequest` runs when
 *   a request is sent, so not on a cache hit
 * @returns {Promise<{lemma: string, url: string|null}[]>}
 */
export function fetchDictionaryEntries(source, term, { signal, onRequest } = {}) {
  const { label, url, rows, entry } = SOURCES[source];
  return cache.fetchCached(
    `${source}:${term.toLowerCase()}`,
    (loaderSignal) => {
      onRequest?.();
      return fetchWithRetry(url(term), {
        signal: loaderSignal,
        service: label,
        makeError: (message, meta) => new DictionaryError(message, meta),
        timeoutMs: SPELLING_SOURCE_TIMEOUT_MS,
        maxRetries: 0,
        onOk: async (res) => {
          const body = await readCapped(res, SPELLING_SOURCE_MAX_BYTES);
          if (body === undefined) throw new DictionaryError(`${label} returned an empty body.`);
          if (body === null) throw new DictionaryError(`${label} returned more than ${SPELLING_SOURCE_MAX_BYTES} bytes.`);
          let list;
          try { list = rows(JSON.parse(body)); } catch { /* reported below */ }
          if (!Array.isArray(list)) throw new DictionaryError(`${label} returned an unexpected answer.`);
          return list.map(entry)
            .filter((e) => typeof e.lemma === 'string')
            .map((e) => ({ lemma: e.lemma, url: safeLink(e.url) }));
        },
      });
    },
    { signal },
  );
}
