// sgbr_spelling_variants — finds period spellings of a German word beyond the ones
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
  'Find further period spellings of a German word and count what they add. ' +
  'Use it after a search, when the user wants everything; an overview does not need it. ' +
  'First search with the spellings you know OR-ed, then pass them as `used_forms`, and doubtful ones ' +
  'as `candidates`. It adds forms from spelling rules and looks the word up in outside dictionaries ' +
  '(Idiotikon, Adelung, Campe). `keep` forms are already in `suggested_query`. `check` forms come with ' +
  'passages: read them before adding the form. A fitting word from `dictionary_words` or ' +
  '`omitted_forms` can go back in as a candidate. Then run `suggested_query`, plus the `check` forms ' +
  'you accept, with sgbr_search, and tell the user which forms you added and which you left out.';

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
    }),
  );
}
