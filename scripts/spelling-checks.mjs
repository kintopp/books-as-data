#!/usr/bin/env node
// Runs the sgbr_spelling_variants pipeline in-process against the configured backend
// (production by default), for the pre-build checks. No MCP connection; not shipped.

import { readFileSync } from 'node:fs';

const USAGE = `Usage: node scripts/spelling-checks.mjs <inputs.json> [--parallel N]

<inputs.json> holds an array of tool inputs, e.g.
  [{ "term": "Heirat", "used_forms": ["Heirath"], "candidates": ["Ehe", "Hüroot"] },
   { "term": "enfant", "word_language": "fr" }]

Writes one JSON line per entry to stdout:
  { input, structured, text, stats: { backend_calls, source_calls, ms }, bytes: { json, text } }
(an entry that fails validation or the call gives { input, error }).
Progress and errors go to stderr. Exit 0 when every entry succeeded, 1 otherwise, 2 on bad usage.

--parallel N  run N entries at once (default 1)
--help        this text

WARNING: this sends real traffic to the configured backend (about 30 requests per
entry, up to about 100, plus 3 to the dictionaries for a German word). It is for manual runs only;
never run it from CI or a test.
`;

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write(USAGE);
  process.exit(0);
}

let file;
let parallel = 1;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--parallel') {
    parallel = Number(argv[++i]);
  } else if (!file && !argv[i].startsWith('-')) {
    file = argv[i];
  } else {
    process.stderr.write(`Unknown argument: ${argv[i]}\n\n${USAGE}`);
    process.exit(2);
  }
}
if (!file || !Number.isInteger(parallel) || parallel < 1) {
  process.stderr.write(USAGE);
  process.exit(2);
}

let inputs;
try {
  inputs = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(inputs)) throw new Error('the file must hold a JSON array');
} catch (err) {
  process.stderr.write(`Cannot read ${file}: ${err.message}\n`);
  process.exit(2);
}

// Dynamic, so the User-Agent carries this entry point: a static import would be
// hoisted above the assignment.
process.env.SGBR_ENTRY_POINT ??= 'spelling-checks';
const { runSpellingVariants } = await import('../src/lib/spelling.js');
const { spellingInputSchema } = await import('../src/tools/spelling-schema.js');
const { mapPool } = await import('../src/lib/async.js');

let failures = 0;
const emit = (row) => process.stdout.write(`${JSON.stringify(row)}\n`);

await mapPool([...inputs.entries()], parallel, async ([i, input]) => {
  const label = `[${i + 1}/${inputs.length}] ${input?.term ?? '(no term)'}`;
  try {
    const parsed = spellingInputSchema.safeParse(input);
    if (!parsed.success) throw new Error(`invalid input: ${parsed.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ')}`);
    process.stderr.write(`${label} ...\n`);
    const { structured, text, stats } = await runSpellingVariants(parsed.data);
    const bytes = { json: Buffer.byteLength(JSON.stringify(structured)), text: Buffer.byteLength(text) };
    emit({ input, structured, text, stats, bytes });
    process.stderr.write(`${label} done: ${stats.backend_calls} calls, ${stats.source_calls} to dictionaries, ${stats.ms} ms${structured.incomplete ? ', INCOMPLETE' : ''}\n`);
  } catch (err) {
    failures++;
    process.stderr.write(`${label} failed: ${err.message}\n`);
    emit({ input, error: err.message });
  }
});

process.exit(failures ? 1 : 0);
