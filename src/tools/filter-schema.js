// Shared zod schema for the `filters` object + the range bounds, so every tool
// that narrows a query (sgbr_search, sgbr_facet_values, sgbr_facet_breakdown)
// exposes the SAME surface, driven off the FACET_DIMENSIONS and RANGE_FILTERS
// registries. Building this once here is what keeps their narrowing from
// drifting apart.

import { z } from 'zod';
import {
  FILTER_DIMENSIONS, FACET_DIMENSIONS, MAX_FILTER_VALUES_PER_DIMENSION, DATERANGE_MAX_YEAR,
  RANGE_FILTERS, RANGE_KEYS,
} from '../config.js';
import { ToolError } from '../lib/errors.js';

// Publication-year bound. Wider than the corpus (1700–1900) on purpose — the
// backend just range-filters, and a caller may legitimately probe the edges.
export const yearSchema = z.number().int().min(1000).max(2100);

// Every RANGE_FILTERS bound, spread into each narrowing tool's input schema.
// Each range is its own clause, so a record without the measure is dropped —
// hence the exclusion notes.
const pagesSchema = z.number().int().min(1).max(DATERANGE_MAX_YEAR);
export const rangeInputs = {
  year_from: yearSchema.optional()
    .describe('Only records published in or after this year (inclusive publication-date range).'),
  year_to: yearSchema.optional()
    .describe('Only records published in or before this year (inclusive publication-date range).'),
  pages_min: pagesSchema.optional().describe(
    'Only records with at least this many page images (a multivolume work counts all its volumes\'); '
    + 'records without scans are excluded.',
  ),
  pages_max: pagesSchema.optional().describe('Only records with at most this many page images (see pages_min).'),
  ocr_quality_min: z.number().int().min(0).max(100).optional().describe(
    'Only records whose OCR quality score (0–100, mostly 90–95) is at least this; records without '
    + 'their own scan (multivolume parent works, metadata-only records) are excluded.',
  ),
};

// One telling of how filter VALUES are found, appended to the three
// filter-bearing tools' `filters` descriptions. The schemas are $ref-free, so
// filtersSchema is inlined once per tool in the model-facing catalogue —
// restating this inside every dimension's own description multiplied one
// sentence by sixty. Per-dimension descriptions carry only the label; don't
// re-add per-dimension boilerplate here, constraints included (see checkValues).
export const FILTER_VALUES_HINT =
  'Dimension values are exact facet values — discover them with sgbr_facet_values '
  + 'facet=<dim> — except object_type, whose enum lists friendly keys.';

// Registry-driven `filters` object: one property per narrowable dimension, so
// the surface can't drift from FACET_DIMENSIONS. Values within a dimension OR;
// different dimensions AND. A dimension carrying a `valueMap` (e.g. object_type)
// takes that map's friendly keys; every other dimension takes exact facet values
// (discoverable via sgbr_facet_values).
//
// The value limits are checked here rather than declared with .min()/.max(), which
// would repeat them in every dimension of every copy in tools/list. They must stay
// enforced: an empty value matches the whole corpus.
const MAX_VALUE_CHARS = 200;
function checkValues(values, ctx) {
  if (values.length < 1) {
    ctx.addIssue({ code: 'custom', message: 'Give at least one value; to drop a dimension, leave it out.' });
  }
  if (values.length > MAX_FILTER_VALUES_PER_DIMENSION) {
    ctx.addIssue({ code: 'custom', message: `At most ${MAX_FILTER_VALUES_PER_DIMENSION} values per dimension; split the query.` });
  }
  values.forEach((v, i) => {
    if (v.length < 1 || v.length > MAX_VALUE_CHARS) {
      ctx.addIssue({ code: 'custom', path: [i], message: `Each value must be 1–${MAX_VALUE_CHARS} characters.` });
    }
  });
}

const filterProps = {};
for (const dim of FILTER_DIMENSIONS) {
  const { label, valueMap } = FACET_DIMENSIONS[dim];
  const values = (valueMap ? z.array(z.enum(Object.keys(valueMap))) : z.array(z.string())).superRefine(checkValues);
  // The valueMap caveat stays per-dimension (it is the one place the friendly
  // key ↔ raw label mismatch can bite); the key list itself lives in the enum.
  const how = valueMap
    ? ' Facets show the raw labels; filters take these friendly keys.'
    : '';
  filterProps[dim] = values.optional().describe(`Filter by ${label}.${how}`);
}
export const filtersSchema = z.object(filterProps).strict();

/** Error map for a narrowing tool's input object: says where a filter dimension given at the top level belongs. */
export const misplacedFilterError = (issue) => {
  const dims = issue.code === 'unrecognized_keys' ? issue.keys.filter((k) => FILTER_DIMENSIONS.includes(k)) : [];
  if (!dims.length) return undefined; // zod's own message
  const others = issue.keys.filter((k) => !dims.includes(k));
  return `Put ${dims.map((d) => `\`${d}\``).join(', ')} inside \`filters\`, e.g. {"filters": {"${dims[0]}": ["<value>"]}}.`
    + (others.length ? ` Unrecognized: ${others.map((k) => `"${k}"`).join(', ')}.` : '');
};

// `exclude` takes the same dimension → values shape as `filters`, as one map (a
// dimension enum + one value schema) instead of seventeen properties, since
// `filters` already lists every dimension with its label. The stale-value caveat
// matters more here than for `filters`: a value matching nothing excludes nothing, and
// the result looks like success; only the best-effort lib/filter_check.js catches it.
const valueMapDims = FILTER_DIMENSIONS.filter((d) => FACET_DIMENSIONS[d].valueMap);
const friendlyKeys = (dim) => Object.keys(FACET_DIMENSIONS[dim].valueMap);
const excludeMap = z.partialRecord(z.enum(FILTER_DIMENSIONS), z.array(z.string()).superRefine(checkValues))
  .superRefine((map, ctx) => {
    for (const dim of valueMapDims) {
      (map[dim] ?? []).forEach((v, i) => {
        if (!friendlyKeys(dim).includes(v)) {
          ctx.addIssue({ code: 'custom', path: [dim, i], message: `${dim} takes one of: ${friendlyKeys(dim).join(', ')}.` });
        }
      });
    }
  });
// zod's record parse drops an own `__proto__` key without an issue, which would run
// the call with that exclusion silently unapplied.
const refuseProtoKey = (raw, ctx) => {
  if (raw && typeof raw === 'object' && Object.hasOwn(raw, '__proto__')) {
    ctx.addIssue({ code: 'custom', message: '`__proto__` is not a dimension.' });
    return z.NEVER;
  }
  return raw;
};
// Without the keys sentence, models copied the facets' raw labels (Band,
// Einzelseite) into exclude.object_type; don't drop it.
export const excludeSchema = z.preprocess(refuseProtoKey, excludeMap).optional().describe(
  'Drop records carrying ANY of these values, per dimension (same keys and exact values as '
  + '`filters`). Unlike a filter it keeps records with no value for that dimension, e.g. the '
  + 'untyped records filters.object_type can never reach. A misspelled value excludes '
  + 'nothing — take values from sgbr_facet_values.'
  + valueMapDims.map((d) => ` ${d} takes only the friendly keys ${friendlyKeys(d).join(', ')}, never the facet's raw labels.`).join(''),
);

// Output twin of the narrowing inputs: the applied_filters echo built by
// src/lib/applied.js#buildApplied. sgbr_search extends it with scope/full_text_only.
// The echo is built from input zod has already validated, so a loose dimension map
// re-checks nothing that matters and keeps two inlined copies of the dimension schema
// per narrowing tool out of tools/list.
const appliedDimsSchema = z.partialRecord(z.enum(FILTER_DIMENSIONS), z.array(z.string()));
export const appliedFiltersSchema = z.object({
  filters: appliedDimsSchema.optional(),
  exclude: appliedDimsSchema.optional(),
  ...rangeInputs,
});

// Tool args → the compiler's narrowing options, so a new narrowing argument is
// forwarded by all three tools or by none.
export const narrowingFrom = (args) => ({
  filters: args.filters,
  exclude: args.exclude,
  ...Object.fromEntries(RANGE_KEYS.map((k) => [k, args[k]])),
});

// Machine-derived dimensions, called out in each tool's `filters` description so
// callers know these are enrichments rather than catalogued data.
export const enrichmentDims = FILTER_DIMENSIONS.filter((d) => FACET_DIMENSIONS[d].enrichment);

// Reject an inverted range before it reaches the backend: the compiler turns each
// bound pair into an Elasticsearch date range whose start is after its end, and the
// backend answers with an opaque HTTP 400 ("all shards failed") that a caller cannot
// self-correct from. A handler-level guard rather than a refine on the tool's input
// object: a check spanning several arguments would make the registered top-level
// schema more than a plain `.strict()` object, and this matches how the tools'
// sibling cross-argument checks (facet ≠ breakdown, the cross-tab cell cap) already
// surface — as actionable ToolErrors. Every tool taking the ranges (sgbr_search,
// sgbr_facet_values, sgbr_facet_breakdown) must call this first.
export function assertRanges(args = {}) {
  for (const { lo, hi } of RANGE_FILTERS) {
    if (hi && args[lo] != null && args[hi] != null && args[lo] > args[hi]) {
      throw new ToolError(
        `\`${lo}\` (${args[lo]}) exceeds \`${hi}\` (${args[hi]}), so the range matches nothing.`,
        'Swap the two bounds — the range is inclusive on both ends.',
      );
    }
  }
}
