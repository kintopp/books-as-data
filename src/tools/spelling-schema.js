// Input and output contracts of sgbr_spelling_variants, shared by the tool and
// the check script.

import { z } from 'zod';
import { yearSchema } from './filter-schema.js';
import { DICTIONARY_NAMES } from '../dictionaries/client.js';
import { LIST_NAMES } from '../lib/spelling_list.js';
import { SPELLING_LANGUAGES } from '../lib/spelling_languages.js';
import {
  SPELLING_TERM_MIN_LEN, SPELLING_TERM_MAX_LEN, SPELLING_MAX_CANDIDATES, SPELLING_MAX_USED_FORMS,
  SPELLING_DEFAULT_YEAR_FROM, SPELLING_DEFAULT_YEAR_TO, SPELLING_MAX_LANGUAGES, SPELLING_SCOPES, SPELLING_MAX_MAX_FORMS,
  SPELLING_DEFAULT_MAX_FORMS, SPELLING_COMMON_MIN_ADDED,
} from '../config.js';

// The emitted JSON Schema drops the length and pattern checks under a transform,
// so the term's description states the bounds. Full text matches the straight apostrophe only.
const wordOf = (re, message) => z.string()
  .transform((s) => s.normalize('NFC').trim().replaceAll('’', "'"))
  .pipe(z.string().min(SPELLING_TERM_MIN_LEN).max(SPELLING_TERM_MAX_LEN).regex(re, message));
const word = wordOf(/^\p{L}+(?:[ '-]\p{L}+)*$/u,
  'letters only; a space, hyphen or apostrophe only between two letters');
const usedWord = wordOf(/^(?:\p{L}+(?:[ '-]\p{L}+)*|\p{L}{2,}\*)$/u,
  'letters only; a space, hyphen or apostrophe only between two letters, or one trailing * on a single word');

const wordLanguage = z.enum(Object.keys(SPELLING_LANGUAGES));

export const spellingInputSchema = z.object({
  term: word.describe(
    `The modern word in its dictionary form, e.g. "Heirat", "enfant", "lacrima" (${SPELLING_TERM_MIN_LEN}-${SPELLING_TERM_MAX_LEN} letters).`,
  ),
  word_language: wordLanguage.default('de').describe('Language of `term`: German, French, Latin, Italian or English. It narrows no search.'),
  used_forms: z.array(usedWord).max(SPELLING_MAX_USED_FORMS).default([]).describe(
    'Only the other spellings and words that a search you have already run, in this `scope`, OR-ed: one per item, '
    + 'as written there, a trailing * included. Gains are measured beyond them, so a form you did not search '
    + 'hides its records: put it in `candidates` instead.',
  ),
  candidates: z.array(word).max(SPELLING_MAX_CANDIDATES).default([]).describe(
    'Forms you want checked: doubtful ones, used or not, and words from `dictionary_words`. '
    + 'The tool adds rule, word-list and dictionary forms itself.',
  ),
  year_from: yearSchema.default(SPELLING_DEFAULT_YEAR_FROM).describe('First publication year counted.'),
  year_to: yearSchema.default(SPELLING_DEFAULT_YEAR_TO).describe('Last publication year counted.'),
  language: z.array(z.string().min(1).max(100)).max(SPELLING_MAX_LANGUAGES).optional().describe(
    'Records to count: exact `language` facet values, OR-ed. For German, pass "Schweizerdeutsch" with "Deutsch": '
    + '"Deutsch" alone drops Swiss German records.',
  ),
  scope: z.enum(SPELLING_SCOPES).default('all').describe('Fields counted, as in sgbr_search.'),
  max_forms: z.number().int().min(1).max(SPELLING_MAX_MAX_FORMS).default(SPELLING_DEFAULT_MAX_FORMS).describe(
    `Most forms returned with ${SPELLING_COMMON_MIN_ADDED} or more added records.`,
  ),
}).strict();

const origin = z.array(z.enum(['model', 'rule', ...LIST_NAMES, ...DICTIONARY_NAMES]));

const sample = z.object({
  id: z.string(), year: z.string().nullable(), rank: z.number().int(),
  snippet: z.string(), source: z.enum(['snippet', 'title']),
});

const form = z.object({
  form: z.string(),
  inflections: z.array(z.string()),
  origin,
  rules: z.array(z.string()),
  links: z.array(z.string()),
  records_added: z.number().int().nullable(),
  language_share: z.number().nullable(),
  flags: z.array(z.enum(['rule_can_change_word', 'not_rule_derived', 'foreign_language', 'rare', 'count_failed'])),
  outcome: z.enum(['keep', 'check']),
  samples: z.array(sample).nullable(),
});

// Every key is always present; a measurement that failed or was not taken is
// null, never 0.
export const spellingOutputSchema = z.object({
  term: z.string(),
  applied: z.object({
    word_language: wordLanguage,
    used_forms: z.array(z.string()),
    year_from: z.number().int(), year_to: z.number().int(),
    scope: z.enum(SPELLING_SCOPES), language: z.array(z.string()).nullable(),
  }),
  baseline: z.object({ query: z.string(), records: z.number().int().nullable(), language_share: z.number().nullable() }),
  in_word_lists: z.boolean(),
  headwords: z.array(z.string()),
  all_new: z.object({ forms: z.number().int(), records_added: z.number().int().nullable() }),
  suggested_query: z.string(),
  suggested_query_note: z.string().nullable(),
  combined: z.object({ records: z.number().int().nullable(), gain_pct: z.number().int().nullable() }),
  forms: z.array(form),
  no_records: z.array(z.string()),
  // `query_length`: qualified, but the suggested query had no room, so it needs a second search.
  omitted_forms: z.array(z.object({
    form: z.string(), origin, records_added: z.number().int().nullable(), reason: z.enum(['form_limit', 'query_length']),
  })),
  dictionary_words: z.array(z.string()),
  sources: z.array(z.object({
    name: z.enum(DICTIONARY_NAMES), status: z.enum(['ok', 'failed', 'skipped']), forms: z.number().int(),
  })),
  incomplete: z.boolean(),
});
