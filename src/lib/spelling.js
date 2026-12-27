// The sgbr_spelling_variants pipeline: collects further spellings from rules, word lists and
// dictionaries, counts what each adds beyond the forms already searched, measures the share of
// it in the word's language and fetches passages for the forms that need a human look. Backend traffic is bounded per call (deadline,
// concurrency) and across calls (shared limiter, count cache).

import { SEARCH_QUERY, FACET_FILTERED_QUERY } from '../graphql/operations.js';
import { graphqlRequest } from '../graphql/client.js';
import { buildSearchVariables, buildFacetVariables } from '../search/compiler.js';
import { DICTIONARY_NAMES, fetchDictionaryEntries } from '../dictionaries/client.js';
import { buildSearchResponse } from './record.js';
import { buildFacetResponse } from './facet.js';
import { createAsyncCache } from './cache.js';
import { createLimiter, mapPool, throwIfAborted } from './async.js';
import { authFingerprint } from './auth.js';
import { ToolError } from './errors.js';
import { SPELLING_LANGUAGES } from './spelling_languages.js';
import { LIST_NAMES } from './spelling_list.js';
import { selectDictionaryForms } from './headwords.js';
import {
  SPELLING_COMMON_MIN_ADDED, SPELLING_LANGUAGE_SHARE_MIN, SPELLING_MAX_RARE_FORMS, SPELLING_COMMON_SAMPLES,
  SPELLING_RARE_SAMPLES, SPELLING_SAMPLE_MAX_CHARS, SPELLING_SAMPLE_MAX_RANK, SPELLING_RARE_PAGE_SIZE,
  SPELLING_LANGUAGE_FACET_SIZE, SPELLING_DEADLINE_MS, SPELLING_REQUEST_TIMEOUT_MS, SPELLING_MAX_RETRIES,
  SPELLING_CALL_CONCURRENCY, SPELLING_SHARED_CONCURRENCY, SPELLING_COUNT_CACHE_MAX, SPELLING_COUNT_CACHE_TTL_MS,
  SPELLING_SAMPLED_FORMS, SPELLING_SAMPLED_FORMS_MAX, SPELLING_MAX_OUTSIDE_FORMS, SPELLING_MAX_DICTIONARY_WORDS, MAX_QUERY_LEN,
} from '../config.js';

const counts = createAsyncCache({ max: SPELLING_COUNT_CACHE_MAX, ttlMs: SPELLING_COUNT_CACHE_TTL_MS });
const shared = createLimiter(SPELLING_SHARED_CONCURRENCY);

const noop = () => {};

const isBareWord = (w) => /^\p{L}+$/u.test(w);
// A word of letters goes out bare, and so does a stem the caller searched with.
// Anything else (the search splits words at hyphens) goes out as a phrase with the
// hyphen as a space.
const clause = (w) => (isBareWord(w.replace(/\*$/, '')) ? w : `"${w.replaceAll('-', ' ')}"`);
const capChars = (s, max) => (s.length > max ? `${s.slice(0, max)}…` : s);
const shipped = new Set(['rule', ...LIST_NAMES]);
const cmpForm = (a, b) => a.form.localeCompare(b.form, 'de');

/**
 * Which forms sgbr_search can take beside the base: entries by what they add, the forms of each
 * in their own order, so that an entry too long for the rest of the query loses its last ones.
 * @returns {Map<object, string[]>} the forms that fit, for every entry
 */
export function fitForms(baseQuery, entries, maxLength = MAX_QUERY_LEN) {
  let room = maxLength - baseQuery.length;
  const fits = (form) => {
    const length = clause(form).length + 1;
    if (length > room) return false;
    room -= length;
    return true;
  };
  return new Map(entries.toSorted((a, b) => b.added - a.added).map((e) => [e, e.forms.filter(fits)]));
}

export async function runSpellingVariants(args, { signal, report = noop } = {}) {
  const started = Date.now();
  const stats = { backend_calls: 0, source_calls: 0, ms: 0 };
  const term = args.term.normalize('NFC').trim();
  const wordLanguage = args.word_language ?? 'de';
  const lang = SPELLING_LANGUAGES[wordLanguage];
  const bare = lang.article?.exec(term)?.[1];
  if (bare) {
    throw new ToolError(`"${term}" is a word with its article, not a dictionary form.`,
      `Call again with term "${bare}"; if you have searched "${term}", put it in \`used_forms\`. The tool adds the forms with ${lang.elided} itself.`);
  }
  const clean = (forms) => {
    const byKey = new Map();
    for (const raw of forms ?? []) {
      const form = raw.normalize('NFC').trim();
      if (form && !byKey.has(form.toLowerCase())) byKey.set(form.toLowerCase(), form);
    }
    byKey.delete(term.toLowerCase());
    return byKey;
  };
  // The base is what the first search covered. A used form named as a candidate is
  // to be checked, so it leaves the base, and the report must not call the base the
  // first search.
  const candidateMap = clean(args.candidates);
  const candidates = [...candidateMap.values()];
  const usedMap = clean(args.used_forms);
  for (const key of candidateMap.keys()) usedMap.delete(key);
  const used = [...usedMap.values()];
  const stems = used.filter((w) => w.endsWith('*')).map((w) => w.slice(0, -1).toLowerCase());
  const base = new Set([term.toLowerCase(), ...usedMap.keys()]);
  const baseQuery = [term, ...used].map(clause).join('|');
  if (baseQuery.length > MAX_QUERY_LEN) {
    throw new ToolError(`The term and its used_forms make a search of ${fmt(baseQuery.length)} characters; sgbr_search takes ${fmt(MAX_QUERY_LEN)}.`,
      'Pass the forms of one search only: `used_forms` holds what a single search OR-ed.');
  }
  // Sorted, so that the count cache key does not depend on the caller's order.
  const exclusions = [term, ...used.toSorted((a, b) => a.localeCompare(b, 'de'))].map((w) => ` -${clause(w)}`).join('');
  const exclusionQuery = (form) => `${clause(form)}${exclusions}`;

  const { year_from: yearFrom, year_to: yearTo, scope, max_forms: maxForms } = args;
  const language = args.language?.length ? [...args.language] : null;
  const isOwnFilter = Boolean(lang.trustsFilter && language?.every((l) => lang.facet.test(l)));
  const ft = scope === 'all' || scope === 'fulltext';
  const countNarrowing = { year_from: yearFrom, year_to: yearTo, ...(language && { filters: { language } }) };
  const unfilteredNarrowing = { year_from: yearFrom, year_to: yearTo };

  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), SPELLING_DEADLINE_MS);
  const callSignal = AbortSignal.any([deadline.signal, ...(signal ? [signal] : [])]);
  let failed = false;

  // A failure the caller did not cause (deadline, timeout, backend error) is
  // recorded and the pipeline goes on; a caller cancel fails the whole call.
  const guarded = async (fn) => {
    try {
      return { ok: true, value: await fn() };
    } catch (err) {
      if (signal?.aborted) throw err;
      failed = true;
      return { ok: false, value: undefined };
    }
  };

  const request = (op, vars, sig) => shared.run(() => {
    stats.backend_calls++;
    return graphqlRequest(op, vars, {
      signal: sig, cache: false, timeoutMs: SPELLING_REQUEST_TIMEOUT_MS, maxRetries: SPELLING_MAX_RETRIES,
    });
  }, sig);

  const cacheKey = (kind, query, langs) => [
    authFingerprint(), kind, query, yearFrom, yearTo, scope, [...(langs ?? [])].sort().join(','),
  ].join('\u0001');

  const countQuery = (query, narrowing = countNarrowing) => counts.fetchCached(
    cacheKey('count', query, narrowing.filters?.language),
    async (sig) => {
      const vars = buildSearchVariables({ query, scope, ...narrowing, page: 1, pageSize: 0 });
      const total = (await request(SEARCH_QUERY, vars, sig))?.search?.totalCount;
      if (typeof total !== 'number') throw new Error('The search returned no total.');
      return total;
    },
    { signal: callSignal },
  );

  const languageBuckets = (query) => counts.fetchCached(
    cacheKey('lang', query, null),
    async (sig) => {
      const vars = buildFacetVariables({
        query, scope, facet: 'language', size: SPELLING_LANGUAGE_FACET_SIZE, ...unfilteredNarrowing,
      });
      const facet = (await request(FACET_FILTERED_QUERY, vars, sig))?.facetFiltered;
      if (!facet) throw new Error('The facet endpoint returned no data.');
      return buildFacetResponse(facet, { name: 'language', query, scope, fullTextOnly: false })
        .structured.values.map(({ value, count }) => ({ value, count }));
    },
    { signal: callSignal },
  );

  // Records of `query` in the word's language, and all of them. The language filter never
  // narrows either.
  const inLanguage = async (query, known) => {
    const buckets = await languageBuckets(query);
    const total = language ? await countQuery(query, unfilteredNarrowing) : known;
    return { total, own: buckets.filter((b) => lang.facet.test(String(b.value))).reduce((n, b) => n + b.count, 0) };
  };
  // Records carry several languages, so the sum can pass the total: hence the cap.
  const shareOf = ({ own, total }) => (total > 0 ? Math.round(Math.max(0, Math.min(1, own / total)) * 100) / 100 : null);

  // Several forms counted as one are measured as the difference to the base: nobody has
  // checked how the backend reads an exclusion after an OR.
  const withBase = (e) => [baseQuery, ...e.forms.map(clause)].join('|');
  const addedBy = async (e) => {
    if (e.forms.length === 1) return countQuery(exclusionQuery(e.form));
    const [all, before] = await Promise.all([countQuery(withBase(e)), countQuery(baseQuery)]);
    return Math.max(0, all - before);
  };
  const shareAddedBy = async (e) => {
    if (e.forms.length === 1) return shareOf(await inLanguage(exclusionQuery(e.form), e.added));
    const [all, before] = await Promise.all([withBase(e), baseQuery].map(async (q) => inLanguage(q, await countQuery(q))));
    return shareOf({ own: all.own - before.own, total: all.total - before.total });
  };

  async function search(query, page, pageSize, { fullTextOnly = false } = {}) {
    const vars = buildSearchVariables({
      query, scope, fullTextOnly, ...countNarrowing,
      ...(fullTextOnly && { exclude: { object_type: ['foldout'] } }), page, pageSize,
    });
    const data = await request(SEARCH_QUERY, vars, callSignal);
    if (!data?.search) throw new Error('The search returned no data.');
    return buildSearchResponse(data.search, { page, pageSize }).structured.results;
  }
  const sampleOf = (r, rank, snippet) => ({
    id: r.id,
    year: r.date ?? null,
    rank,
    snippet: capChars(snippet ?? r.title ?? '(untitled)', SPELLING_SAMPLE_MAX_CHARS),
    source: snippet != null ? 'snippet' : 'title',
  });

  // An entry of several forms: one passage from each of the first ones that has any, since the
  // highlighter reads one word at a time.
  async function samplesOf(e, sampler, wanted) {
    const found = new Map();
    for (const [i, form] of e.forms.slice(0, SPELLING_SAMPLED_FORMS_MAX).entries()) {
      if (i >= SPELLING_SAMPLED_FORMS && found.size) break;
      const samples = await sampler({ form, added: e.added });
      for (const s of e.forms.length === 1 ? samples : samples.filter((x) => !found.has(x.id)).slice(0, 1)) found.set(s.id, s);
      if (found.size >= wanted) break;
    }
    return [...found.values()];
  }

  async function commonSamples(e) {
    const size = SPELLING_COMMON_SAMPLES;
    const q = Math.min(Math.floor(e.added / 4), SPELLING_SAMPLE_MAX_RANK);
    let page = Math.floor(q / size) + 1;
    let results = await search(clause(e.form), page, size, { fullTextOnly: ft });
    if (!results.length && page > 1) {
      page = 1;
      results = await search(clause(e.form), page, size, { fullTextOnly: ft });
    }
    return results.map((r, i) => sampleOf(r, (page - 1) * size + i + 1, ft ? r.snippets?.[0] : undefined));
  }

  async function rareSamples(e) {
    const [added, plain] = await Promise.all([
      search(exclusionQuery(e.form), 1, SPELLING_RARE_PAGE_SIZE),
      ft ? search(clause(e.form), 1, SPELLING_RARE_PAGE_SIZE) : [],
    ]);
    const snippetOf = new Map(plain.map((r) => [r.id, r.snippets?.[0]]));
    return added.slice(0, SPELLING_RARE_SAMPLES)
      .map((r, i) => sampleOf(r, i + 1, ft ? snippetOf.get(r.id) : undefined));
  }

  // A source that fails costs its forms, not the call. Apart from `guarded`, since
  // `incomplete` speaks of corpus measurements only.
  async function lookUp(name) {
    try {
      const entries = await fetchDictionaryEntries(name, term, {
        signal: callSignal, onRequest: () => { stats.source_calls++; },
      });
      return { name, status: 'ok', entries };
    } catch (err) {
      throwIfAborted(signal, err);
      return { name, status: 'failed', entries: [] };
    }
  }

  try {
    // 1a. Dictionaries. Only the term leaves for them, never the caller's other forms.
    const lookups = lang.dictionaries && isBareWord(term)
      ? await Promise.all(DICTIONARY_NAMES.map(lookUp))
      : DICTIONARY_NAMES.map((name) => ({ name, status: 'skipped', entries: [] }));
    throwIfAborted(signal);
    const found = selectDictionaryForms(term, Object.fromEntries(lookups.map((l) => [l.name, l.entries])));

    // 1b. Candidates: the model's, then the rules', the word lists' and the dictionaries'.
    const byLower = new Map();
    const inBase = (form) => base.has(form.toLowerCase());
    // Every record of such a form was found by a used stem, so it can add nothing.
    const isCovered = (form) => form.toLowerCase().split(/[ -]/).some((w) => stems.some((s) => w.startsWith(s)));
    const entryFor = (form) => {
      const lower = form.toLowerCase();
      if (!byLower.has(lower)) {
        byLower.set(lower, { form, forms: [form], origin: [], rules: [], links: [], group: null, listed: null, added: null, share: null, flags: [], samples: null });
      }
      return byLower.get(lower);
    };
    for (const form of candidates) entryFor(form).origin = ['model'];
    // A form that adds nothing is reported unless only the rules or the word lists gave it.
    const reportedAtZero = (e) => e.origin.some((o) => !shipped.has(o));
    const { suggestions, traps, listed: inWordLists, headwords } = lang.suggest(term, yearFrom, used.filter((w) => !w.endsWith('*')), ft);
    const pastCap = new Set();
    for (const s of suggestions) {
      // Of several forms counted as one, those a used stem covers go too; a single one is reported below.
      const forms = s.forms.filter((f) => !inBase(f) && (s.forms.length === 1 || !isCovered(f)));
      if (!forms.length) continue;
      const e = entryFor(forms.find((f) => byLower.has(f.toLowerCase())) ?? forms[0]);
      // Two candidates that are endings of one spelling belong to its one entry.
      for (const f of forms) if (byLower.get(f.toLowerCase()) !== e) byLower.delete(f.toLowerCase());
      const has = new Set(e.forms.map((f) => f.toLowerCase()));
      e.forms.push(...forms.filter((f) => !has.has(f.toLowerCase())));
      for (const o of s.origin) if (!e.origin.includes(o)) e.origin.push(o);
      if (s.rules.length && !e.rules.length) e.rules = s.rules;
      e.group ??= s.group;
      if (s.listed) {
        e.listed = { sure: s.listed.sure || Boolean(e.listed?.sure), ambiguous: s.listed.ambiguous || Boolean(e.listed?.ambiguous) };
      }
      if (s.pastCap) pastCap.add(e);
    }
    for (const { form, sources, url } of found.forms) {
      if (inBase(form)) continue;
      const e = entryFor(form);
      e.origin.push(...sources);
      if (url) e.links.push(url);
    }
    const all = [...byLower.values()].filter((e) => !isCovered(e.form));
    const coveredForms = [...byLower.values()].filter((e) => isCovered(e.form) && reportedAtZero(e)).map((e) => e.form);
    // Counted before the limits: what each dictionary offered beyond the first search.
    const sources = lookups.map(({ name, status }) => ({
      name, status, forms: all.filter((e) => e.origin.includes(name)).length,
    }));
    const outsideOnly = all.filter((e) => e.origin.every((o) => DICTIONARY_NAMES.includes(o)));
    const uncountedRules = all.filter((e) => pastCap.has(e) && e.origin.every((o) => o === 'rule' || o === 'latin'));
    const uncounted = new Set([...uncountedRules, ...outsideOnly.slice(SPELLING_MAX_OUTSIDE_FORMS)]);
    const entries = all.filter((e) => !uncounted.has(e));
    entries.forEach((e, i) => { e.idx = i; });
    const dictionaryWords = found.words
      .filter((w) => !inBase(w) && !isCovered(w) && !byLower.has(w.toLowerCase())).slice(0, SPELLING_MAX_DICTIONARY_WORDS);

    // 1c. What all new forms add together.
    const [baseline, total] = await Promise.all([
      guarded(() => countQuery(baseQuery)),
      entries.length
        ? guarded(() => countQuery([baseQuery, ...entries.flatMap((e) => e.forms).map(clause)].join('|')))
        : { value: undefined },
    ]).then((rs) => rs.map((r) => r.value ?? null));
    throwIfAborted(signal);
    let allAdded = null;
    if (!entries.length) allAdded = 0;
    else if (baseline !== null && total !== null) allAdded = total - baseline;

    const result = (rest) => {
      const structured = {
        term,
        applied: { word_language: wordLanguage, used_forms: used, year_from: yearFrom, year_to: yearTo, scope, language },
        baseline: { query: baseQuery, records: baseline, language_share: null },
        in_word_lists: inWordLists,
        headwords,
        all_new: { forms: entries.length, records_added: allAdded },
        ...rest,
        dictionary_words: dictionaryWords,
        sources,
        incomplete: failed || deadline.signal.aborted,
      };
      stats.ms = Date.now() - started;
      return { structured, text: buildSpellingText(structured), stats };
    };
    const notCounted = [...uncounted].map((e) => ({ form: e.form, origin: e.origin, records_added: null, reason: 'form_limit' }));

    if (allAdded === 0) {
      report(4, 4);
      return result({
        suggested_query: baseQuery,
        suggested_query_note: null,
        combined: { records: baseline, gain_pct: baseline === null ? null : 0 },
        forms: [],
        no_records: [...entries.filter(reportedAtZero).map((e) => e.form), ...coveredForms],
        omitted_forms: notCounted,
      });
    }

    // 2. Count
    await mapPool(entries, SPELLING_CALL_CONCURRENCY, async (e) => {
      const r = await guarded(() => addedBy(e));
      e.added = r.ok ? r.value : null;
    });
    throwIfAborted(signal);
    report(1, 4);

    // 3. Sort and limit
    const noRecords = entries.filter((e) => e.added === 0 && reportedAtZero(e)).map((e) => e.form);
    const known = (e) => e.origin.some((o) => shipped.has(o));
    const common = entries.filter((e) => e.added >= SPELLING_COMMON_MIN_ADDED).sort((a, b) =>
      (known(b) - known(a)) || (b.added - a.added) || cmpForm(a, b));
    const rare = entries.filter((e) => e.added > 0 && e.added < SPELLING_COMMON_MIN_ADDED)
      .sort((a, b) => (b.added - a.added) || cmpForm(a, b));
    const failedForms = entries.filter((e) => e.added === null).sort((a, b) =>
      (b.origin.includes('model') - a.origin.includes('model')) || (a.idx - b.idx));
    const keptCommon = common.slice(0, maxForms);
    const keptRare = rare.slice(0, SPELLING_MAX_RARE_FORMS);
    const omitted = [...common.slice(maxForms), ...rare.slice(SPELLING_MAX_RARE_FORMS)]
      .map((e) => ({ form: e.form, origin: e.origin, records_added: e.added, reason: 'form_limit' }));
    omitted.push(...notCounted);

    // 4. Language
    let baselineShare = null;
    const langUnits = [
      async () => { baselineShare = (await guarded(async () => shareOf(await inLanguage(baseQuery, baseline)))).value ?? null; },
      ...keptCommon.map((e) => async () => {
        const r = await guarded(() => shareAddedBy(e));
        e.share = r.ok ? r.value : null;
      }),
    ];
    await mapPool(langUnits, SPELLING_CALL_CONCURRENCY, (u) => u());
    throwIfAborted(signal);
    report(2, 4);
    const measured = keptCommon.filter((e) => e.share !== null);
    const demoted = keptCommon.filter((e) => e.share === null);
    failedForms.push(...demoted);

    // 6 (first half). Classify, so that step 5 knows which forms need passages.
    for (const e of measured) {
      const isRule = e.origin.includes('rule');
      const sure = e.listed?.sure;
      if (!isRule && !sure) e.flags.push('not_rule_derived');
      const otherWord = traps.has(e.form.toLowerCase()) || e.listed?.ambiguous;
      if (isRule && !sure && (e.group === 'change' || otherWord)) e.flags.push('rule_can_change_word');
      // l'homme in a German book is the French word, quoted.
      const isProof = lang.elisionIsProof && e.rules.includes('elided');
      if (e.share < SPELLING_LANGUAGE_SHARE_MIN && !isProof && !isOwnFilter) e.flags.push('foreign_language');
    }
    for (const e of keptRare) e.flags.push('rare');
    for (const e of failedForms) e.flags.push('count_failed');
    for (const e of [...measured, ...keptRare]) e.samples = e.flags.length ? null : [];

    // 5. Passages
    const needsPassages = [...measured, ...keptRare].filter((e) => e.flags.length);
    const passageUnits = needsPassages.map((e) => async () => {
      const r = await guarded(() => (e.added < SPELLING_COMMON_MIN_ADDED
        ? samplesOf(e, rareSamples, SPELLING_RARE_SAMPLES) : samplesOf(e, commonSamples, SPELLING_COMMON_SAMPLES)));
      e.samples = r.ok ? r.value : null;
    });
    await mapPool(passageUnits, SPELLING_CALL_CONCURRENCY, (u) => u());
    throwIfAborted(signal);
    report(3, 4);

    // 7. Combine
    const qualified = measured.filter((e) => !e.flags.length);
    const fitted = fitForms(baseQuery, qualified);
    const cut = [];
    for (const [e, forms] of fitted) {
      if (forms.length === e.forms.length) continue;
      // Only a whole entry has a count to name; what is left of a cut one is counted again.
      omitted.push(...e.forms.filter((f) => !forms.includes(f)).map((form) => (
        { form, origin: e.origin, records_added: e.forms.length === 1 ? e.added : null, reason: 'query_length' })));
      if (forms.length) cut.push(Object.assign(e, { forms, form: forms[0] }));
    }
    await mapPool(cut, SPELLING_CALL_CONCURRENCY, async (e) => { e.added = (await guarded(() => addedBy(e))).value ?? null; });
    const keep = qualified.filter((e) => fitted.get(e).length);
    const isForeignUnfiltered = isOwnFilter && keep.some((e) => e.share < SPELLING_LANGUAGE_SHARE_MIN);
    const suggestedQuery = [baseQuery, ...keep.flatMap((e) => e.forms).map(clause)].join('|');
    let combined = baseline;
    if (keep.length) combined = (await guarded(() => countQuery(suggestedQuery))).value ?? null;
    throwIfAborted(signal);
    report(4, 4);

    const outForm = (e) => ({
      form: e.form,
      inflections: e.forms.slice(1),
      origin: e.origin,
      rules: e.rules,
      links: e.links,
      records_added: e.added,
      language_share: e.share,
      flags: e.flags,
      outcome: e.flags.length ? 'check' : 'keep',
      samples: e.samples,
    });
    const gain = combined == null || baseline == null || baseline === 0
      ? null : Math.round(((combined - baseline) / baseline) * 100);
    return result({
      baseline: { query: baseQuery, records: baseline, language_share: baselineShare },
      suggested_query: suggestedQuery,
      suggested_query_note: isForeignUnfiltered ? `Only with the language filter ${language.join(' or ')}: without it, some of its forms mostly find books in other languages.` : null,
      combined: { records: combined, gain_pct: gain },
      forms: [...measured.filter((e) => fitted.get(e)?.length !== 0), ...keptRare, ...failedForms].map(outForm),
      no_records: [...noRecords, ...coveredForms],
      omitted_forms: omitted,
    });
  } finally {
    clearTimeout(timer);
  }
}

const fmt = (n) => (n == null ? 'not measured' : n.toLocaleString('en-US'));

function originLabel(f) {
  return f.origin.map((o) => {
    if (o === 'rule' && f.rules.length) return `rule: ${f.rules.join('+')}`;
    if (!shipped.has(o)) return o;
    return `word list ${o}${f.rules.length && !f.origin.includes('rule') ? ` (${f.rules.join('+')})` : ''}`;
  }).join(', ');
}

function newFormsLine({ forms, records_added: added }, { dictionaries }) {
  if (!forms) {
    return `New forms tried: none; ${dictionaries ? 'the rules, the word list and the dictionaries' : 'the rules and the word lists'} gave no form beyond the base search.`;
  }
  if (added === 0) return `New forms tried: ${forms}. None adds a record beyond the base search.`;
  if (added === null) return `New forms tried: ${forms}; what they add together was not measured.`;
  return `New forms tried: ${forms}, adding ${fmt(added)} records together.`;
}

// Compact text rendering of the structured result: a host may pass the model
// only this channel, so every id and every null reads out in words.
export function buildSpellingText(s) {
  const { applied, baseline, combined } = s;
  const wordLang = SPELLING_LANGUAGES[applied.word_language];
  const pct = (share) => (share == null ? null : `${Math.round(share * 100)}% ${wordLang.name}`);
  const lang = applied.language ? `, language ${applied.language.join('|')}` : '';
  const lines = [
    `Spelling variants of "${s.term}"${wordLang === SPELLING_LANGUAGES.de ? '' : ` (${wordLang.name})`} beyond the base search (${baseline.query}; ${applied.year_from}–${applied.year_to}, `
    + `scope ${applied.scope}${lang}): ${fmt(baseline.records)} records`
    + `${pct(baseline.language_share) ? `, ${pct(baseline.language_share)}` : ''}.`,
    newFormsLine(s.all_new, wordLang),
  ];
  if (s.in_word_lists && s.headwords.length > 1) {
    lines.push(`"${s.term}" was looked up as a word of its own. It can also be a form of ${s.headwords.slice(1).map((h) => `"${h}"`).join(' or ')}: if that is meant, call again with it as \`term\`.`);
  } else if (s.in_word_lists && s.headwords.length) {
    lines.push(`"${s.term}" was looked up under "${s.headwords[0]}", its dictionary form.`);
  } else if (s.headwords.length) {
    lines.push(`"${s.term}" can be a form of ${s.headwords.map((h) => `"${h}"`).join(' or ')}: call again with one of them as \`term\` for its spellings.`);
  } else if (applied.word_language === 'la' && !s.in_word_lists) {
    lines.push(`"${s.term}" is not in the Latin word list, which holds nouns and adjectives: ${s.all_new.forms ? 'only the forms you gave were tried' : 'no spelling was tried for it'}.`);
  }
  const keep = s.forms.filter((f) => f.outcome === 'keep');
  const check = s.forms.filter((f) => f.outcome === 'check');
  if (keep.length) {
    const gain = combined.gain_pct == null ? '' : ` (${combined.gain_pct >= 0 ? '+' : ''}${combined.gain_pct}%)`;
    lines.push(`Suggested query: ${s.suggested_query} → ${fmt(combined.records)} records${gain}.${s.suggested_query_note ? ` ${s.suggested_query_note}` : ''}`);
  } else {
    const same = applied.used_forms.length ? 'the base search unchanged' : 'the term alone';
    const why = s.omitted_forms.some((o) => o.reason === 'query_length') ? 'it leaves no room for another form' : 'no form qualified as keep';
    lines.push(`Suggested query: ${s.suggested_query} (${same}; ${why}).`);
  }
  for (const f of s.forms) {
    const added = f.records_added == null ? 'count not measured' : `+${fmt(f.records_added)} added`;
    const share = pct(f.language_share);
    const head = `${f.outcome === 'keep' ? 'keep ' : 'check'}  ${f.form}${f.inflections.length ? ` (with ${f.inflections.join(', ')})` : ''}   ${added}${share ? `, ${share}` : ''}   [${originLabel(f)}]`;
    lines.push([head, f.flags.length && `flags: ${f.flags.join(', ')}`, ...f.links].filter(Boolean).join('   '));
    if (f.outcome === 'check') {
      if (f.samples == null) lines.push('       passages: not fetched');
      for (const x of f.samples ?? []) {
        lines.push(`       #${x.rank} ${x.id}${x.year ? ` (${x.year})` : ''} ${x.source}: "${x.snippet}"`);
      }
    }
  }
  if (s.forms.some((f) => f.rules.includes('ocr_long_s'))) {
    lines.push('Forms marked ocr_long_s are misreadings by the OCR (a printed long s read as f), not period spellings: search with them, but quote the word with s.');
  }
  if (s.forms.some((f) => f.rules.includes('long_s'))) {
    lines.push('Forms marked long_s have the long s (ſ) of the printed page, which full-text search keeps apart from s: search with them, but they are no other spelling.');
  }
  if (s.forms.some((f) => f.rules.includes('elided'))) {
    lines.push(`Forms marked elided are the same word with ${wordLang.elided}, which full-text search keeps as one word; those with f are misreadings of a long s. Search with them, but they are no other spelling.`);
  }
  if (s.forms.some((f) => f.rules.includes('ocr_tz'))) {
    lines.push('Forms marked ocr_tz are misreadings by the OCR (a printed tz read as ß), not period spellings: search with them, but quote the word with tz.');
  }
  if (s.no_records.length) lines.push(`Add no records: ${s.no_records.join(', ')}`);
  const tooLong = s.omitted_forms.filter((o) => o.reason === 'query_length');
  if (tooLong.length) {
    lines.push(`Good forms left out because the suggested query is at the ${fmt(MAX_QUERY_LEN)} characters that sgbr_search takes: ${tooLong.map((o) => o.form).join(', ')}. Search them in a second query, OR-ed; as candidates they would be left out again.`);
  }
  const overLimit = s.omitted_forms.filter((o) => o.reason === 'form_limit');
  if (overLimit.length) {
    const items = overLimit.map((o) => `${o.form} (${o.records_added == null ? 'not counted' : `+${fmt(o.records_added)}`}, ${o.origin.join('+')})`);
    lines.push(`Left out by limits: ${items.join(', ')}`);
  }
  if (s.dictionary_words.length) {
    lines.push(`Other dictionary words (not counted; pass a fitting one as a candidate): ${s.dictionary_words.join(', ')}`);
  }
  const sourcesWith = (status) => s.sources.filter((x) => x.status === status).map((x) => x.name);
  const asked = s.sources.filter((x) => x.status !== 'skipped').map((x) => x.name);
  if (asked.length) {
    lines.push(`Outside dictionary services asked: ${asked.join(', ')}. Only the word "${s.term}" was sent to them.`);
  }
  if (sourcesWith('failed').length) lines.push(`Dictionary not reached: ${sourcesWith('failed').join(', ')}.`);
  if (sourcesWith('skipped').length) {
    lines.push(`Dictionaries not consulted: they ${wordLang.dictionaries ? 'take a single word only' : 'cover German only'}.`);
  }
  if (s.incomplete) {
    lines.push('Incomplete: some counts or passages failed or ran out of time; forms marked count_failed were not measured.');
  }
  const names = (list) => (list.length ? list.map((f) => f.form).join(', ') : 'none');
  lines.push(
    `For your report to the user: the search ${baseline.query} finds ${fmt(baseline.records)} records; `
    + `the suggested query finds ${fmt(combined.records)}. Added (keep): ${names(keep)}.`
    + `${check.length ? ` To judge from their passages (check): ${names(check)}.` : ''}`
    + `${asked.length ? ' Tell the user that the word was looked up in these outside dictionaries.' : ''}`,
  );
  return lines.join('\n');
}
