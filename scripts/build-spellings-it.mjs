#!/usr/bin/env node
// Builds the Italian word lists in src/data/. Run by hand, never by the build or by CI.
// Rerun it after a change to src/lib/spelling_rules_it.js, since all three are computed from the rules.
//
//   node scripts/build-spellings-it.mjs <morph-it_048.txt> [--out DIR]
//
// <morph-it_048.txt>  from https://docs.sslmit.unibo.it/doku.php?id=resources:morph-it (Latin-1)

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { italianSpellings, regularPlurals } from '../src/lib/spelling_rules_it.js';
import { longSAsF } from '../src/lib/spelling_list.js';

const { values, positionals: [source] } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' } } });
if (!source) throw new Error('usage: build-spellings-it.mjs <morph-it_048.txt> [--out DIR]');
const out = resolve(values.out ?? join(dirname(fileURLToPath(import.meta.url)), '../src/data'));

const isWord = (w) => /^[a-zàèéìòù]{2,40}$/.test(w);
const lemmas = new Map(); // form -> every lemma it belongs to
const nouns = new Map(); // form -> its nouns; an adjective beside a noun (noto, nota) is no other word
const plurals = new Map(); // noun or adjective -> its plurals, the masculine ones of an adjective
const add = (map, key, value) => map.set(key, (map.get(key) ?? new Set()).add(value));
for (const line of readFileSync(source, 'latin1').split('\n')) {
  const [form, lemma, tag] = line.trimEnd().split('\t');
  if (!tag || !isWord(form) || !isWord(lemma)) continue;
  add(lemmas, form, lemma);
  const noun = tag.startsWith('NOUN');
  if (!noun && !tag.startsWith('ADJ:pos')) continue;
  if (noun) add(nouns, form, lemma);
  if (!plurals.has(lemma)) plurals.set(lemma, new Set());
  if (noun ? tag.endsWith(':p') : tag.endsWith('+m+p')) plurals.get(lemma).add(form);
}

const others = (map, form, word) => [...(map.get(form) ?? [])].some((l) => l !== word);
// Where the changed form is a word of its own too, it is nearly always this one (annuncio, annunzio).
const SAME = new Set(['cio_zio', 'zio_cio', 'ist_inst', 'uffi_offi']);
const pluralLines = [];
const trapLines = [];
const longS = new Set();
for (const [word, known] of [...plurals].sort(([a], [b]) => (a < b ? -1 : 1))) {
  const real = [...known].filter((p) => p !== word).sort();
  // The rules make the -ii of principii themselves, beside principi.
  const ruled = regularPlurals(word);
  const madeAnyway = /.{3}io$/.test(word) ? [`${word.slice(0, -2)}ii`] : [];
  // Old -cie beside -ce is no mistake of the rule.
  const isRight = real.every((p) => [...ruled, ...madeAnyway].includes(p)) && (/[cg]ia$/.test(word) || madeAnyway.length > 0 || ruled.every((p) => known.has(p)));
  if (known.size && !isRight) pluralLines.push([word, ...real].join('\t'));
  const entries = italianSpellings(word, known.size && !isRight ? real : ruled);
  const trapped = entries.flatMap(({ forms, rules, group }) => forms.filter((f) => (
    group === 'change' ? !SAME.has(rules[0]) && others(lemmas, f, word) : rules[0] === 'plural' && others(nouns, f, word))));
  if (trapped.length) trapLines.push([word, ...trapped].join('\t'));
  for (const form of [word, ...entries.flatMap((e) => e.forms)]) {
    const misread = longSAsF(form);
    if (misread !== form && lemmas.has(misread)) longS.add(misread);
  }
}
const write = (name, lines) => {
  writeFileSync(join(out, name), `${lines.join('\n')}\n`);
  console.log(`${name}: ${lines.length} lines`);
};
write('italian-plurals.tsv', pluralLines);
write('italian-rule-traps.tsv', trapLines);
write('italian-long-s-traps.tsv', [...longS].sort());
