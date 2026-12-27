#!/usr/bin/env node
// Builds src/data/english-long-s-traps.tsv. Run by hand, never by the build or by CI.
//
//   node scripts/build-spellings-en.mjs <scowl-2020.12.07/final> [--out DIR]
//
// <final>  the word lists of SCOWL, from http://wordlist.aspell.net/

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { longSAsF } from '../src/lib/spelling_list.js';

const { values, positionals: [source] } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' } } });
if (!source) throw new Error('usage: build-spellings-en.mjs <scowl final folder> [--out DIR]');
const out = resolve(values.out ?? join(dirname(fileURLToPath(import.meta.url)), '../src/data'));

// Rarer words than SCOWL's level 70 are hardly met.
const MAX_LEVEL = 70;
const words = new Set(readdirSync(source).filter((name) => {
  const [, level] = /^(?:english|american|british|british_z)-words\.(\d+)$/.exec(name) ?? [];
  return level && Number(level) <= MAX_LEVEL;
}).flatMap((name) => readFileSync(join(source, name), 'latin1').split('\n')).filter((w) => /^[a-z]{3,}$/.test(w)));

// A modern word that at most one of the period texts has (fizzle) is a misread long s where it is found in an old book.
const texts = new Map(readFileSync(new URL('./english-long-s-counts.tsv', import.meta.url), 'utf8').split('\n')
  .filter((l) => l && !l.startsWith('#')).map((l) => l.split('\t')).map(([word, , n]) => [word, Number(n)]));
const isUsed = (word) => (texts.get(word) ?? 0) > 1 || word.startsWith('fuck');

// Period spellings of other words, which SCOWL lacks: wifes (wives), beside wises.
const OLD_WORDS = ['wifes'];

const traps = [...new Set([...OLD_WORDS, ...[...words].filter((w) => longSAsF(w) !== w).map(longSAsF).filter((f) => words.has(f) && isUsed(f))])].sort();
writeFileSync(join(out, 'english-long-s-traps.tsv'), `${traps.join('\n')}\n`);
console.log(`english-long-s-traps.tsv: ${traps.length} lines`);
