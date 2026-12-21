// Input and output contracts of sgbr_spelling_variants, shared by the tool and
// the check script.

import { z } from 'zod';
import { yearSchema } from './filter-schema.js';
import {
  SPELLING_TERM_MIN_LEN, SPELLING_TERM_MAX_LEN, SPELLING_MAX_CANDIDATES, SPELLING_DEFAULT_YEAR_FROM,
  SPELLING_DEFAULT_YEAR_TO, SPELLING_MAX_LANGUAGES, SPELLING_SCOPES, SPELLING_MAX_MAX_FORMS,
  SPELLING_DEFAULT_MAX_FORMS, SPELLING_COMMON_MIN_ADDED,
} from '../config.js';

// The emitted JSON Schema drops the length and pattern checks under a transform,
// so the term's description states the bounds.
const word = z.string()
  .transform((s) => s.normalize('NFC').trim())
  .pipe(z.string().min(SPELLING_TERM_MIN_LEN).max(SPELLING_TERM_MAX_LEN)
    .regex(/^\p{L}+(?:[ '-]\p{L}+)*$/u, 'letters only; a space, hyphen or apostrophe only between two letters'));

export const spellingInputSchema = z.object({
  term: word.describe(`The modern German word, e.g. "Heirat" (${SPELLING_TERM_MIN_LEN}-${SPELLING_TERM_MAX_LEN} letters).`),
  candidates: z.array(word).max(SPELLING_MAX_CANDIDATES).default([]).describe(
    'Your own candidate spellings, period words and dialect forms included, likely or not; '
    + 'the server adds rule-derived spellings itself.',
  ),
  year_from: yearSchema.default(SPELLING_DEFAULT_YEAR_FROM).describe('First publication year counted.'),
  year_to: yearSchema.default(SPELLING_DEFAULT_YEAR_TO).describe('Last publication year counted.'),
  language: z.array(z.string().min(1).max(100)).max(SPELLING_MAX_LANGUAGES).optional().describe(
    'Exact `language` facet values, OR-ed. Pass "Schweizerdeutsch" with "Deutsch": '
    + '"Deutsch" alone drops Swiss German records.',
  ),
  scope: z.enum(SPELLING_SCOPES).default('all').describe('Fields counted, as in sgbr_search.'),
  max_forms: z.number().int().min(1).max(SPELLING_MAX_MAX_FORMS).default(SPELLING_DEFAULT_MAX_FORMS).describe(
    `Most forms returned with ${SPELLING_COMMON_MIN_ADDED} or more added records.`,
  ),
}).strict();

const origin = z.array(z.enum(['model', 'rule']));

const sample = z.object({
  id: z.string(), year: z.string().nullable(), rank: z.number().int(),
  snippet: z.string(), source: z.enum(['snippet', 'title']),
});

const form = z.object({
  form: z.string(),
  origin,
  rules: z.array(z.string()),
  records_added: z.number().int().nullable(),
  german_share: z.number().nullable(),
  flags: z.array(z.enum(['rule_can_change_word', 'not_rule_derived', 'foreign_language', 'rare', 'count_failed'])),
  outcome: z.enum(['keep', 'check']),
  samples: z.array(sample).nullable(),
});

// Every key is always present; a measurement that failed or was not taken is
// null, never 0.
export const spellingOutputSchema = z.object({
  term: z.string(),
  applied: z.object({
    year_from: z.number().int(), year_to: z.number().int(),
    scope: z.enum(SPELLING_SCOPES), language: z.array(z.string()).nullable(),
  }),
  baseline: z.object({ query: z.string(), records: z.number().int().nullable(), german_share: z.number().nullable() }),
  suggested_query: z.string(),
  combined: z.object({ records: z.number().int().nullable(), gain_pct: z.number().int().nullable() }),
  forms: z.array(form),
  no_records: z.array(z.string()),
  omitted_forms: z.array(z.object({ form: z.string(), origin, records_added: z.number().int().nullable() })),
  incomplete: z.boolean(),
});
