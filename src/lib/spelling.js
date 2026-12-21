// The sgbr_spelling_variants pipeline: counts what each candidate spelling adds
// beyond the modern term, measures its German share and fetches passages for the
// forms that need a human look. Backend traffic is bounded per call (deadline,
// concurrency) and across calls (shared limiter, count cache).

import { SEARCH_QUERY, FACET_FILTERED_QUERY } from '../graphql/operations.js';
import { graphqlRequest } from '../graphql/client.js';
import { buildSearchVariables, buildFacetVariables } from '../search/compiler.js';
import { buildSearchResponse } from './record.js';
import { buildFacetResponse } from './facet.js';
import { createAsyncCache } from './cache.js';
import { createLimiter, mapPool, throwIfAborted } from './async.js';
import { authFingerprint } from './auth.js';
import { ruleForms } from './spelling_rules.js';
import {
  SPELLING_COMMON_MIN_ADDED, SPELLING_GERMAN_SHARE_MIN, SPELLING_MAX_RARE_FORMS, SPELLING_COMMON_SAMPLES,
  SPELLING_RARE_SAMPLES, SPELLING_SAMPLE_MAX_CHARS, SPELLING_SAMPLE_MAX_RANK, SPELLING_RARE_PAGE_SIZE,
  SPELLING_LANGUAGE_FACET_SIZE, SPELLING_DEADLINE_MS, SPELLING_REQUEST_TIMEOUT_MS, SPELLING_MAX_RETRIES,
  SPELLING_CALL_CONCURRENCY, SPELLING_SHARED_CONCURRENCY, SPELLING_COUNT_CACHE_MAX, SPELLING_COUNT_CACHE_TTL_MS,
  SPELLING_GERMAN_RE,
} from '../config.js';

const counts = createAsyncCache({ max: SPELLING_COUNT_CACHE_MAX, ttlMs: SPELLING_COUNT_CACHE_TTL_MS });
const shared = createLimiter(SPELLING_SHARED_CONCURRENCY);

const noop = () => {};

// A word of letters goes out bare. Anything else (the search splits words at
// hyphens) goes out as a phrase with the hyphen as a space.
const clause = (w) => (/^\p{L}+$/u.test(w) ? w : `"${w.replaceAll('-', ' ')}"`);
const exclusionQuery = (form, term) => `${clause(form)} -${clause(term)}`;
const capChars = (s, max) => (s.length > max ? `${s.slice(0, max)}…` : s);
const cmpForm = (a, b) => a.form.localeCompare(b.form, 'de');

export async function runSpellingVariants(args, { signal, report = noop } = {}) {
  const started = Date.now();
  const stats = { backend_calls: 0, ms: 0 };
  const term = args.term.normalize('NFC').trim();
  const { year_from: yearFrom, year_to: yearTo, scope, max_forms: maxForms } = args;
  const language = args.language?.length ? [...args.language] : null;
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

  // German records among `query`'s, as a share of `denominator`. The language
  // filter never narrows it. Records carry several languages, so the sum can pass
  // the denominator: hence the cap.
  const germanShare = async (query, denominator) => {
    const buckets = await languageBuckets(query);
    const total = language ? await countQuery(query, unfilteredNarrowing) : denominator;
    if (!total) return null;
    const german = buckets.filter((b) => SPELLING_GERMAN_RE.test(String(b.value))).reduce((n, b) => n + b.count, 0);
    return Math.round(Math.min(1, german / total) * 100) / 100;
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
      search(exclusionQuery(e.form, term), 1, SPELLING_RARE_PAGE_SIZE),
      search(clause(e.form), 1, SPELLING_RARE_PAGE_SIZE),
    ]);
    const snippetOf = new Map(plain.map((r) => [r.id, r.snippets?.[0]]));
    return added.slice(0, SPELLING_RARE_SAMPLES)
      .map((r, i) => sampleOf(r, i + 1, ft ? snippetOf.get(r.id) : undefined));
  }

  try {
    // 1. Candidates
    const entries = [];
    const byLower = new Map();
    const termLower = term.toLowerCase();
    for (const raw of args.candidates ?? []) {
      const form = raw.normalize('NFC').trim();
      const lower = form.toLowerCase();
      if (!form || lower === termLower || byLower.has(lower)) continue;
      const entry = { form, origin: ['model'], rules: [], group: null, added: null, share: null, flags: [], samples: null };
      byLower.set(lower, entry);
      entries.push(entry);
    }
    const { forms: ruled, overflow } = ruleForms(term);
    const omittedRule = [];
    for (const rf of ruled) {
      const hit = byLower.get(rf.form.toLowerCase());
      if (hit) {
        Object.assign(hit, { origin: ['model', 'rule'], rules: rf.rules, group: rf.group });
      } else {
        entries.push({ form: rf.form, origin: ['rule'], rules: rf.rules, group: rf.group, added: null, share: null, flags: [], samples: null });
      }
    }
    for (const rf of overflow) {
      const hit = byLower.get(rf.form.toLowerCase());
      if (hit) Object.assign(hit, { origin: ['model', 'rule'], rules: rf.rules, group: rf.group });
      else omittedRule.push({ form: rf.form, origin: ['rule'], records_added: null });
    }
    entries.forEach((e, i) => { e.idx = i; });

    // 2. Count
    const termQuery = clause(term);
    let baseline = null;
    const countUnits = [
      async () => { baseline = (await guarded(() => countQuery(termQuery))).value ?? null; },
      ...entries.map((e) => async () => {
        const r = await guarded(() => countQuery(exclusionQuery(e.form, term)));
        e.added = r.ok ? r.value : null;
      }),
    ];
    await mapPool(countUnits, SPELLING_CALL_CONCURRENCY, (u) => u());
    throwIfAborted(signal);
    report(1, 4);

    // 3. Sort and limit
    const noRecords = entries.filter((e) => e.added === 0 && e.origin.includes('model')).map((e) => e.form);
    const common = entries.filter((e) => e.added >= SPELLING_COMMON_MIN_ADDED).sort((a, b) =>
      (b.origin.includes('rule') - a.origin.includes('rule')) || (b.added - a.added) || cmpForm(a, b));
    const rare = entries.filter((e) => e.added > 0 && e.added < SPELLING_COMMON_MIN_ADDED)
      .sort((a, b) => (b.added - a.added) || cmpForm(a, b));
    const failedForms = entries.filter((e) => e.added === null).sort((a, b) =>
      (b.origin.includes('model') - a.origin.includes('model')) || (a.idx - b.idx));
    const keptCommon = common.slice(0, maxForms);
    const keptRare = rare.slice(0, SPELLING_MAX_RARE_FORMS);
    const omitted = [...common.slice(maxForms), ...rare.slice(SPELLING_MAX_RARE_FORMS)]
      .map((e) => ({ form: e.form, origin: e.origin, records_added: e.added }));
    omitted.push(...omittedRule);

    // 4. Language
    let baselineShare = null;
    const langUnits = [
      async () => { baselineShare = (await guarded(() => germanShare(termQuery, baseline))).value ?? null; },
      ...keptCommon.map((e) => async () => {
        const r = await guarded(() => germanShare(exclusionQuery(e.form, term), e.added));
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
      if (!e.origin.includes('rule')) e.flags.push('not_rule_derived');
      if (e.group === 'change') e.flags.push('rule_can_change_word');
      if (e.share < SPELLING_GERMAN_SHARE_MIN) e.flags.push('foreign_language');
    }
    for (const e of keptRare) e.flags.push('rare');
    for (const e of failedForms) e.flags.push('count_failed');
    for (const e of [...measured, ...keptRare]) e.samples = e.flags.length ? null : [];

    // 5. Passages
    const needsPassages = [...measured, ...keptRare].filter((e) => e.flags.length);
    const passageUnits = needsPassages.map((e) => async () => {
      const r = await guarded(() => (e.added < SPELLING_COMMON_MIN_ADDED ? rareSamples(e) : commonSamples(e)));
      e.samples = r.ok ? r.value : null;
    });
    await mapPool(passageUnits, SPELLING_CALL_CONCURRENCY, (u) => u());
    throwIfAborted(signal);
    report(3, 4);

    // 7. Combine
    const keep = measured.filter((e) => !e.flags.length);
    const suggestedQuery = [term, ...keep.map((e) => e.form)].map(clause).join('|');
    let combined = baseline;
    if (keep.length) combined = (await guarded(() => countQuery(suggestedQuery))).value ?? null;
    throwIfAborted(signal);
    report(4, 4);

    const outForm = (e) => ({
      form: e.form,
      origin: e.origin,
      rules: e.rules,
      records_added: e.added,
      german_share: e.share,
      flags: e.flags,
      outcome: e.flags.length ? 'check' : 'keep',
      samples: e.samples,
    });
    const gain = combined == null || baseline == null || baseline === 0
      ? null : Math.round(((combined - baseline) / baseline) * 100);
    const structured = {
      term,
      applied: { year_from: yearFrom, year_to: yearTo, scope, language },
      baseline: { query: termQuery, records: baseline, german_share: baselineShare },
      suggested_query: suggestedQuery,
      combined: { records: combined, gain_pct: gain },
      forms: [...measured, ...keptRare, ...failedForms].map(outForm),
      no_records: noRecords,
      omitted_forms: omitted,
      incomplete: failed || deadline.signal.aborted,
    };
    stats.ms = Date.now() - started;
    return { structured, text: buildSpellingText(structured), stats };
  } finally {
    clearTimeout(timer);
  }
}

const fmt = (n) => (n == null ? 'not measured' : n.toLocaleString('en-US'));
const pct = (share) => (share == null ? null : `${Math.round(share * 100)}% German`);

function originLabel(f) {
  return f.origin.map((o) => (o === 'rule' && f.rules.length ? `rule: ${f.rules.join('+')}` : o)).join(', ');
}

// Compact text rendering of the structured result: a host may pass the model
// only this channel, so every id and every null reads out in words.
export function buildSpellingText(s) {
  const { applied, baseline, combined } = s;
  const lang = applied.language ? `, language ${applied.language.join('|')}` : '';
  const lines = [
    `Spelling variants of "${s.term}" (${applied.year_from}–${applied.year_to}, scope ${applied.scope}${lang}): `
    + `${fmt(baseline.records)} records for the term alone`
    + `${pct(baseline.german_share) ? `, ${pct(baseline.german_share)}` : ''}.`,
  ];
  const keep = s.forms.filter((f) => f.outcome === 'keep');
  const check = s.forms.filter((f) => f.outcome === 'check');
  if (keep.length) {
    const gain = combined.gain_pct == null ? '' : ` (${combined.gain_pct >= 0 ? '+' : ''}${combined.gain_pct}%)`;
    lines.push(`Suggested query: ${s.suggested_query} → ${fmt(combined.records)} records${gain}.`);
  } else {
    lines.push(`Suggested query: ${s.suggested_query} (the term alone; no form qualified as keep).`);
  }
  for (const f of s.forms) {
    const added = f.records_added == null ? 'count not measured' : `+${fmt(f.records_added)} added`;
    const share = pct(f.german_share);
    const head = `${f.outcome === 'keep' ? 'keep ' : 'check'}  ${f.form}   ${added}${share ? `, ${share}` : ''}   [${originLabel(f)}]`;
    lines.push(f.flags.length ? `${head}   flags: ${f.flags.join(', ')}` : head);
    if (f.outcome === 'check') {
      if (f.samples == null) lines.push('       passages: not fetched');
      for (const x of f.samples ?? []) {
        lines.push(`       #${x.rank} ${x.id}${x.year ? ` (${x.year})` : ''} ${x.source}: "${x.snippet}"`);
      }
    }
  }
  if (s.no_records.length) lines.push(`No records: ${s.no_records.join(', ')}`);
  if (s.omitted_forms.length) {
    const items = s.omitted_forms.map((o) => `${o.form} (${o.records_added == null ? 'not counted' : `+${fmt(o.records_added)}`}, ${o.origin.join('+')})`);
    lines.push(`Left out by limits: ${items.join(', ')}`);
  }
  if (s.incomplete) {
    lines.push('Incomplete: some counts or passages failed or ran out of time; forms marked count_failed were not measured.');
  }
  const names = (list) => (list.length ? list.map((f) => f.form).join(', ') : 'none');
  lines.push(
    `For your report to the user: "${s.term}" alone finds ${fmt(baseline.records)} records; `
    + `the suggested query finds ${fmt(combined.records)}. Added (keep): ${names(keep)}.`
    + `${check.length ? ` To judge from their passages (check): ${names(check)}.` : ''}`,
  );
  return lines.join('\n');
}
