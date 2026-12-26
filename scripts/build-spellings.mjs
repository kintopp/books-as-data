#!/usr/bin/env node
// Builds src/data/german-spellings.tsv and src/data/german-rule-traps.tsv from
// downloaded DTAK files. Run by hand, never by the build or by CI. Rerun it after a
// change to src/lib/spelling_rules.js, since the traps are computed from the rules.
//
//   hf download textplus-bbaw/dtak-transnormer-basic-v1 --repo-type dataset --local-dir <dir>
//   node scripts/build-spellings.mjs <dir>/data [--out <dir>] [--splits train] [--no-clean] [--verbose]

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { ruleForms, tzAsSz } from '../src/lib/spelling_rules.js';
import { SPELLING_TERM_MIN_LEN, SPELLING_TERM_MAX_LEN } from '../src/config.js';

const MIN_TEXTS = 3;
const MIN_SHARE = 0.5;
const MIN_GERMAN = 0.6;
const YEARS = [1700, 1899];
// How many times commoner one of an ss/ß pair must be to absorb the other unread.
const MERGE_RATIO = 10;
// Pairs below that ratio that are two words; the other pairs were read and are one.
const TWO_WORDS = new Set(['masse', 'maße', 'massen', 'maßen', 'floss', 'floß', 'schoss', 'schoß']);

const fold = (s) => s.replaceAll('ſ', 's').replaceAll('ꝛ', 'r').replace(/([aouAOU])\u0364/g, '$1\u0308').normalize('NFC');
const words = (s) => fold(s).match(/\p{L}+/gu) ?? [];
const isCapital = (w) => w[0] !== w[0].toLowerCase();
const swiss = (w) => w.replaceAll('ß', 'ss');

// "modern\tprinted" -> [uses, texts, uses as a noun]; sentences whose word counts differ are skipped.
function countFiles(files) {
  const total = new Map();
  for (const file of files) {
    const inText = new Map();
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      const d = JSON.parse(line);
      const year = Number(d.date ?? /(\d{4})$/.exec(d.basename ?? basename(file, '.jsonl'))?.[1]);
      if (year < YEARS[0] || year > YEARS[1] || (d.lang_de ?? 1) < MIN_GERMAN) continue;
      const printed = words(d.orig);
      const modern = words(d.norm);
      if (printed.length !== modern.length) continue;
      for (let i = 0; i < printed.length; i++) {
        const key = `${modern[i]}\t${printed[i]}`.toLowerCase();
        const e = inText.get(key) ?? [0, 0];
        inText.set(key, e);
        e[0]++;
        // The first word of a sentence has a capital, noun or not.
        if (i && isCapital(modern[i])) e[1]++;
      }
    }
    for (const [key, [uses, nouns]] of inText) {
      const e = total.get(key);
      if (e) { e[0] += uses; e[1] += 1; e[2] += nouns; } else total.set(key, [uses, 1, nouns]);
    }
  }
  return total;
}

// modern -> printed -> { uses, texts, nouns }
async function readPairs(dir, splits) {
  const files = splits.flatMap((split) => readdirSync(join(dir, split), { recursive: true })
    .filter((f) => f.endsWith('.jsonl')).map((f) => join(dir, split, f))).sort();
  const n = Math.min(6, availableParallelism());
  const parts = await Promise.all(Array.from({ length: n }, (_, k) => new Promise((ok, fail) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: files.filter((_f, i) => i % n === k) });
    worker.once('message', ok);
    worker.once('error', fail);
  })));
  const pairs = new Map();
  for (const part of parts) {
    for (const [key, [uses, texts, nouns]] of part) {
      const [m, o] = key.split('\t');
      if (!pairs.has(m)) pairs.set(m, new Map());
      const forms = pairs.get(m);
      const e = forms.get(o) ?? { uses: 0, texts: 0, nouns: 0 };
      forms.set(o, { uses: e.uses + uses, texts: e.texts + texts, nouns: e.nouns + nouns });
    }
  }
  return { pairs, texts: files.length };
}

const usesOf = (forms) => [...forms.values()].reduce((n, e) => n + e.uses, 0);

// The modern column sometimes keeps the printed ss or ß (Strasse beside Straße).
// Returns the modern words that stay apart from a twin.
function mergeTwins(pairs) {
  const apart = new Set();
  const undecided = [];
  const merged = [];
  for (const keys of [...Map.groupBy(pairs.keys(), swiss).values()]) {
    if (keys.length < 2) continue;
    const ranked = keys.map((k) => [k, usesOf(pairs.get(k))]).sort((a, b) => b[1] - a[1]);
    const [main, mainUses] = ranked[0];
    for (const [k, uses] of ranked.slice(1)) {
      if (TWO_WORDS.has(k)) {
        apart.add(main).add(k);
        continue;
      }
      (uses * MERGE_RATIO > mainUses ? undecided : merged).push([mainUses, uses, main, k]);
      const into = pairs.get(main);
      for (const [o, e] of pairs.get(k)) {
        const t = into.get(o) ?? { uses: 0, texts: 0, nouns: 0 };
        into.set(o, { uses: t.uses + e.uses, texts: Math.max(t.texts, e.texts), nouns: t.nouns + e.nouns });
      }
      pairs.delete(k);
    }
  }
  return { apart, undecided, merged };
}

// How many texts a pair needs when its two sides still differ by one or two letters
// after the regular differences are folded away. More letters apart is another word.
const TEXTS_BY_DISTANCE = [MIN_TEXTS, 10, 40];
// The regular differences of the period (th/t, ey/ei, c/k, ie/i, doubled letters …), in order.
const REGULAR = [
  [/ß/g, 'ss'], [/ph/g, 'f'], [/ä|ae|æ/g, 'e'], [/oe/g, 'ö'], [/ue/g, 'ü'], [/qu|qv/g, 'kw'], [/c(?=[eiy])/g, 'z'],
  [/ch/g, 'X'], [/ck|c/g, 'k'], [/tz/g, 'z'], [/dt/g, 't'], [/h/g, ''], [/[yj]/g, 'i'], [/ie/g, 'i'], [/v/g, 'f'],
  [/ti(?=o)/g, 'zi'], [/e(?=[tnlr])/g, ''], [/(.)\1+/g, '$1'],
];
const skeleton = (w) => REGULAR.reduce((s, [re, to]) => s.replace(re, to), w);

function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

const LETTERS = /^[a-zß-öø-ÿ]+$/;
const LETTER_SWAPS = [['s', 'f'], ['n', 'u']];

// Macht is a noun and a verb, machet only the verb. Told apart by the verb's ending or vowel (stund), since
// a plain respelling that the texts happen to have in the verb alone (Greiffen) is one of the noun too.
const MIN_NOUN_SHARE = 0.1;
const MAX_VERB_FORM_PCT = 50;
function isVerbForm(word, form, forms) {
  const verbal = (/(?<!e)t$/.test(word) && /et$/.test(form)) || (/and$/.test(word) && /uh?nd$/.test(form));
  if (!verbal) return false;
  const nounShare = (es) => es.reduce((n, e) => n + e.nouns, 0) / es.reduce((n, e) => n + e.uses, 0);
  const share = nounShare([...forms.values()]);
  return share >= MIN_NOUN_SHARE && nounShare([forms.get(form)]) < share * 0.2;
}

// Why a listed form is not a spelling of `word`, or null. `known` is the word and its other forms.
function defect(word, form, texts, known) {
  if (!LETTERS.test(word) || !LETTERS.test(form)) return 'letters';
  if (form.length < SPELLING_TERM_MIN_LEN || form.length > SPELLING_TERM_MAX_LEN) return 'length';
  for (const [w, wTexts] of known) {
    if (w === form) continue;
    // Only an ending that the word itself lacks or has: Weiss is no inflection of Weis for Weiß.
    if (!/[sß]$/.test(word) && ['s', 'es'].some((end) => form === w + end)) return 'ending';
    if (['e', 'en', 'et', 'er', 'es'].some((end) => word.endsWith(end) && w === form + end)) return 'stem';
    if (w.length === form.length && wTexts > texts) {
      const at = [...w].flatMap((c, i) => (c === form[i] ? [] : [i]));
      if (at.every((i) => LETTER_SWAPS.some((p) => p.includes(w[i]) && p.includes(form[i])))) return 'misread';
    }
  }
  if (texts < (TEXTS_BY_DISTANCE[editDistance(skeleton(word), skeleton(form))] ?? Infinity)) return 'distance';
  return null;
}

async function main() {
  const { values: opts, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '../src/data') },
      splits: { type: 'string', default: 'train,validation,test' },
      'no-clean': { type: 'boolean', default: false },
      verbose: { type: 'boolean', default: false },
    },
  });
  if (positionals.length !== 1) {
    console.error('usage: build-spellings.mjs <DTAK data directory> [--out DIR] [--splits train,validation,test] [--no-clean] [--verbose]');
    process.exit(2);
  }
  const clean = !opts['no-clean'];
  const { pairs, texts } = await readPairs(positionals[0], opts.splits.split(','));
  const { apart, undecided, merged } = clean ? mergeTwins(pairs) : { apart: new Set(), undecided: [], merged: [] };

  const printed = new Map();
  for (const forms of pairs.values()) {
    for (const [o, e] of forms) {
      const t = printed.get(o) ?? { uses: 0, texts: 0 };
      printed.set(o, { uses: t.uses + e.uses, texts: t.texts + e.texts });
    }
  }

  const list = [];
  const traps = [];
  const dropped = {};
  let count = 0;
  for (const m of [...pairs.keys()].sort()) {
    const forms = pairs.get(m);
    const share = (o) => (forms.get(o)?.uses ?? 0) / printed.get(o).uses;
    const pct = (o) => Math.min(Math.floor(share(o) * 100), isVerbForm(m, o, forms) ? MAX_VERB_FORM_PCT : 100);
    const listed = [...forms].filter(([o, e]) => o !== m && e.texts >= MIN_TEXTS && share(o) >= MIN_SHARE)
      .sort((a, b) => b[1].texts - a[1].texts || b[1].uses - a[1].uses || (a[0] < b[0] ? -1 : 1));
    const known = [[m, forms.get(m)?.texts ?? 0], ...listed.map(([o, e]) => [o, e.texts])];
    const wordFits = m.length >= SPELLING_TERM_MIN_LEN && m.length <= SPELLING_TERM_MAX_LEN;
    const kept = !clean ? listed : listed.filter(([o, e]) => {
      const why = wordFits ? defect(m, o, e.texts, known) : 'length';
      if (why) (dropped[why] ??= []).push(`${m}>${o}(${e.texts})`);
      return !why;
    });
    count += kept.length;
    // A word with a twin is written even without forms: its line says that it is a word of its own.
    if (kept.length || apart.has(m)) {
      list.push([m, ...kept.map(([o, e]) => `${o}:${e.texts}:${pct(o)}`)].join('\t'));
    }
    if (!wordFits || Math.max(...[...forms.values()].map((e) => e.texts)) < MIN_TEXTS) continue;
    const { forms: ruled, overflow } = ruleForms(m);
    const other = [...new Set([...[...ruled, ...overflow].map((f) => f.form), tzAsSz(m)])]
      .filter((o) => o !== m && o.length >= SPELLING_TERM_MIN_LEN && (printed.get(o)?.texts ?? 0) >= MIN_TEXTS && share(o) < MIN_SHARE);
    if (other.length) traps.push([m, ...other].join('\t'));
  }

  mkdirSync(opts.out, { recursive: true });
  writeFileSync(join(opts.out, 'german-spellings.tsv'), `${list.join('\n')}\n`);
  writeFileSync(join(opts.out, 'german-rule-traps.tsv'), `${traps.join('\n')}\n`);
  console.error(`${texts} texts: ${count} spellings of ${list.length} words, ${traps.length} words with traps`);
  for (const [why, items] of Object.entries(dropped)) console.error(`dropped (${why}): ${items.length}`);
  if (opts.verbose) {
    const top = (rows) => rows.sort((a, b) => b[1] - a[1]).map((r) => `${r[2]} ${r[0]} / ${r[3]} ${r[1]}`).join('\n');
    console.log(`## undecided\n${top(undecided)}\n## merged\n${top(merged)}`);
    for (const [why, items] of Object.entries(dropped)) console.log(`## ${why}\n${items.join('\n')}`);
  }
}

if (isMainThread) await main();
else parentPort.postMessage(countFiles(workerData));
