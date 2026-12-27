// sgbr_spelling_variants — finds period spellings of a German, French, Latin, Italian or English word beyond the ones
// already searched, and checks what each adds. The work is in lib/spelling.js.

import { runSpellingVariants } from '../lib/spelling.js';
import { progressReporter } from '../lib/progress.js';
import { withTool } from '../lib/tool.js';
import { assertRanges } from './filter-schema.js';
import { spellingInputSchema, spellingOutputSchema } from './spelling-schema.js';
import { READ_ONLY_ANNOTATIONS } from '../config.js';

export const SPELLING_VARIANTS_TOOL_NAME = 'sgbr_spelling_variants';

// Codex cuts a description at 1,000 bytes.
const description =
  'Find more period spellings of a German, French, Latin, Italian or English word. ' +
  'Set `word_language`; the tool counts what each spelling adds. ' +
  'Never call it before you have searched: first run sgbr_search with the spellings you know OR-ed, then ' +
  'pass exactly those as `used_forms`, and forms you doubt as `candidates`. ' +
  'For a user who wants everything, not an overview. Forms come from rules and word lists. ' +
  'Only a German word is also sent to two outside services, the Idiotikon and the Woerterbuchnetz (Adelung, Campe): ' +
  'tell the user before calling, and name them in your report. ' +
  '`keep` forms are already in `suggested_query`. `check` forms come with passages: read them before adding the form. ' +
  '`inflections` are searched with their form. A fitting word from `dictionary_words` or ' +
  '`omitted_forms` (`form_limit`) can go back in as a candidate. Then run `suggested_query`, plus the `check` forms ' +
  'you accept, with sgbr_search, and tell the user which forms you added and which you left out.';

// What the log line says of a result: enough to judge the rules and each dictionary.
const summarise = (s) => ({
  incomplete: s.incomplete,
  word_language: s.applied.word_language,
  first_search: s.baseline.query,
  records: s.baseline.records,
  new_forms: s.all_new.forms,
  records_added: s.all_new.records_added,
  suggested_records: s.combined.records,
  forms: s.forms.map((f) => ({
    form: f.form, origin: f.origin.join('+'), added: f.records_added, share: f.language_share, outcome: f.outcome,
    ...(f.flags.length && { flags: f.flags }),
  })),
  no_records: s.no_records,
  omitted: s.omitted_forms.length,
  sources: Object.fromEntries(s.sources.map((x) => [x.name, x.status === 'ok' ? x.forms : x.status])),
});

export function registerSpellingVariantsTool(server) {
  server.registerTool(
    SPELLING_VARIANTS_TOOL_NAME,
    {
      title: 'Spelling Variants',
      description,
      inputSchema: spellingInputSchema,
      outputSchema: spellingOutputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withTool(SPELLING_VARIANTS_TOOL_NAME, 'Spelling variants failed', async (args, ctx) => {
      assertRanges(args);
      const { structured, text } = await runSpellingVariants(args, {
        signal: ctx?.mcpReq?.signal, report: progressReporter(ctx),
      });
      return { content: [{ type: 'text', text }], structuredContent: structured };
    }, { summarise }),
  );
}
