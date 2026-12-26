#!/usr/bin/env node
// Builds the French word lists in src/data/. Run by hand, never by the build or by CI.
// Rerun it after a change to src/lib/spelling_rules_fr.js, since the traps are computed from the rules.
//
//   node scripts/build-spellings-fr.mjs <raw.json> <lem17.tsv.gz> <modern.txt> [--out DIR] [--skip TEXT,…]
//
// <raw.json>      the wikitext of Wikisource:Dictionnaire/A … /Z, one MediaWiki API reply:
//                 https://fr.wikisource.org/w/api.php?action=query&prop=revisions&rvprop=ids|timestamp|content
//                 &rvslots=main&format=json&formatversion=2&titles=Wikisource:Dictionnaire/A|…|Wikisource:Dictionnaire/Z
// <lem17.tsv.gz>  Data/presto_max_v4.tsv of https://github.com/e-ditiones/LEM17, gzipped
// <modern.txt>    modern French words with their inflections, one per line (Grammalecte's lexicon); only a
//                 filter, so that no modern word is taken for an old spelling
// --skip          LEM17 texts to leave out, by the start of their file name: for scoring on unseen texts

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';
import { canElide, frenchPlurals, frenchRuleForms } from '../src/lib/spelling_rules_fr.js';
import { longSAsF, longSKept } from '../src/lib/spelling_list.js';
import { SPELLING_TERM_MIN_LEN, SPELLING_TERM_MAX_LEN } from '../src/config.js';

// Counts of the f-forms that are modern words too, which the library's books can tell from a misread long s.
const LONG_S_COUNTS = new URL('./french-long-s-counts.tsv', import.meta.url);
const ALL_RECORDS = { early: 65166, late: 93801 };
// Books of after 1850 have hardly any long s. Forms that can only be misread (efprit) keep a share of about
// 0.01 of their earlier frequency there, real words (ferment, fuite) one of 0.3 and more.
const MAX_LATE_SHARE = 0.03;
// Everyday German words, which a search for one of them more likely means.
const GERMAN_TOO = new Set(`
  abolition abonnement ache affirmatif agitation ale aller alternative ambulante amendement analogie anarchie anime ans
  apparat appellation arbitrage arche archive are argumentation arien armes artillerie attentat attribut auge
  administration assistent association astronomie auguste bise dimension dispensation disposition dissertation district
  examen exclusive explosion extra halte harmonie hart heu horde hure intelligente interne intervention intime ire italiens
  occidentale ode offerte orange orbe ordre organe orient oriental original originale ovale urne
  grosse grosses historien illustration liste magister magistrat manifeste mission offensive passive
  pause pension phase position positive post protestation provision quasi renaissance respect reste restitution saison
  saline sein signal sils solide solo sonde sorte stade stagnation statut sterling subalterne substitut substitution subtile
  successive suspension symbole synode transport transporte tresse version vision visitation
`.trim().split(/\s+/));
const MIN_TEXTS = 2;
const MIN_SHARE = 0.5;
// How many texts a pair needs by the letters its two sides still differ in once the regular
// differences are folded away. LEM17 files soymesmes under même and contesse under comte.
const TEXTS_BY_DISTANCE = [MIN_TEXTS, 3, 20];
const REGULAR = [
  [/œ/g, 'oe'], [/(?<=[aeiou])s(?=[bcdfghlmnpqrtv])/g, ''], [/y/g, 'i'], [/oi/g, 'ai'], [/ph/g, 'f'], [/h/g, ''], [/[td](?=s$)/g, ''],
  [/(?:e?s|x|z|e)$/, ''], [/[xz]/g, 's'], [/c(?=[ei])|ç/g, 's'], [/[aeo]u/g, 'u'], [/(.)\1+/g, '$1'],
];
// Nouns and adjectives: a verb's forms share a lemma without sharing a spelling.
const TAGS = new Set(['Nc', 'Ag']);

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '../src/data') },
    skip: { type: 'string', default: '' },
  },
});
if (positionals.length !== 3) {
  console.error('usage: build-spellings-fr.mjs <raw.json> <lem17.tsv.gz> <modern.txt> [--out DIR] [--skip TEXT,…]');
  process.exit(2);
}
const [rawFile, lem17File, modernFile] = positionals;
const skip = opts.skip.split(',').filter(Boolean);

// No tilde: it marks an abbreviation of early print (enfãt), which nobody searches for.
const LETTERS = /^[a-zàâäçéèêëîïôöùûüÿœæ]+$/;
const fits = (w) => LETTERS.test(w) && w.length >= SPELLING_TERM_MIN_LEN && w.length <= SPELLING_TERM_MAX_LEN;
const byText = (a, b) => (a < b ? -1 : Number(a > b));
const save = (name, lines) => writeFileSync(join(opts.out, name), `${lines.join('\n')}\n`);

const modern = new Set(readFileSync(modernFile, 'utf8').normalize('NFC').split('\n').map((l) => l.trim()).filter((w) => w && w === w.toLowerCase()));

// Wikisource: "*old: modern" lines, inverted. A line of several words is a phrase, not a spelling.
const wiki = new Map();
const filedUnder = new Map();
const plain = (s) => s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
for (const page of JSON.parse(readFileSync(rawFile, 'utf8')).query.pages) {
  for (const line of page.revisions[0].slots.main.content.split('\n')) {
    if (!line.startsWith('*')) continue;
    const parts = line.replace(/^\*+/, '').split(':');
    const [old, word] = parts.map(plain);
    if (parts.length !== 2 || !fits(old) || !fits(word) || old === word) continue;
    if (!wiki.has(word)) wiki.set(word, new Set());
    wiki.get(word).add(old);
    if (!filedUnder.has(old)) filedUnder.set(old, new Set());
    filedUnder.get(old).add(word);
  }
}
save('french-wikisource.tsv', [...wiki].sort(([a], [b]) => byText(a, b)).map(([w, forms]) => [w, ...[...forms].sort(byText)].join('\t')));

// LEM17: form -> lemma, by text.
const pairs = new Map();
const printed = new Map();
let text;
const bump = (map, key) => {
  const e = map.get(key) ?? { uses: 0, texts: new Set() };
  e.uses++;
  e.texts.add(text);
  map.set(key, e);
};
for (const line of gunzipSync(readFileSync(lem17File)).toString('utf8').split('\n')) {
  const [form, lemma, tag] = line.split('\t');
  if (form.endsWith('.tsv')) { text = skip.some((s) => form.startsWith(s)) ? null : form; continue; }
  if (!text || !tag || form === 'form') continue;
  const [f, l] = [form, lemma].map((w) => w.normalize('NFC').toLowerCase());
  if (!fits(f) || !fits(l)) continue;
  bump(printed, f);
  if (!pairs.has(l)) pairs.set(l, { tagged: new Map(), all: new Map() });
  bump(pairs.get(l).all, f);
  if (TAGS.has(tag)) bump(pairs.get(l).tagged, f);
}
const skeleton = (w) => REGULAR.reduce((s, [re, to]) => s.replace(re, to), w.replaceAll('ç', 's').normalize('NFD').replace(/\p{M}/gu, ''));
function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
const textsNeeded = (lemma, form) => Math.min(...[lemma, ...frenchPlurals(lemma)]
  .map((w) => TEXTS_BY_DISTANCE[editDistance(skeleton(w), skeleton(form))] ?? Infinity));
// The share of a modern word's uses that are not `lemma`'s, from which a rule that makes it needs a look.
const MIN_OTHER_SHARE = 0.1;
const share = (lemma, form) => (pairs.get(lemma)?.all.get(form)?.uses ?? 0) / printed.get(form).uses;
const lemmasOf = new Map();
const printedFor = new Map();
for (const [lemma, { all }] of pairs) {
  for (const [f, e] of all) printedFor.set(f, [...printedFor.get(f) ?? [], [lemma, e]]);
  for (const [f, e] of all) if (e.uses > (lemmasOf.get(f)?.uses ?? 0)) lemmasOf.set(f, { lemma, uses: e.uses });
}
const mainLemma = (form) => lemmasOf.get(form)?.lemma;
// LEM17 gives nearly every guere to guerre, Wikisource gives it to guère: its share cannot be trusted.
// A feminine or plural that Wikisource lists on its own (dernière) is no such conflict.
const isContested = (lemma, form) => {
  const words = [...filedUnder.get(form) ?? []];
  return words.length > 0 && words.every((w) => mainLemma(w) && !mainLemma(w).split('|').includes(lemma)
    && !w.startsWith(lemma) && !frenchPlurals(lemma).includes(w));
};
const MAX_CONTESTED_PCT = 50;
const pct = (lemma, form) => Math.min(Math.floor(share(lemma, form) * 100), isContested(lemma, form) ? MAX_CONTESTED_PCT : 100);
const lem17 = [];
const traps = [];
const searched = new Set([...modern, ...printed.keys(), ...filedUnder.keys()]);
let count = 0;
for (const lemma of [...new Set([...pairs.keys(), ...modern])].filter(fits).sort(byText)) {
  const kept = !modern.has(lemma) || !pairs.has(lemma) ? [] : [...pairs.get(lemma).tagged]
    .filter(([f, e]) => f !== lemma && !modern.has(f) && e.texts.size >= textsNeeded(lemma, f) && share(lemma, f) >= MIN_SHARE)
    .sort((a, b) => b[1].texts.size - a[1].texts.size || b[1].uses - a[1].uses || byText(a[0], b[0]));
  count += kept.length;
  if (kept.length) lem17.push([lemma, ...kept.map(([f, e]) => `${f}:${e.texts.size}:${pct(lemma, f)}`)].join('\t'));
  if (!modern.has(lemma)) continue;
  // LEM17 gives attachés and attachans to the verb: no other word for someone who asks for attaché.
  const own = new Set([lemma, mainLemma(lemma), ...mainLemma(lemma)?.split('|') ?? []]);
  const isOther = (f) => (printed.get(f)?.texts.size ?? 0) >= MIN_TEXTS && share(lemma, f) < MIN_SHARE && !own.has(mainLemma(f))
    && !(wiki.get(lemma)?.has(f) && isContested(mainLemma(f), f));
  // Prés, printed for près more often than not, is still a word of its own today.
  const isOtherToday = (f) => {
    if (!modern.has(f) || !printed.has(f)) return false;
    const other = [...printedFor.get(f)].filter(([l]) => !l.startsWith('@') && !l.split('|').some((x) => own.has(x)));
    return new Set(other.flatMap(([, e]) => [...e.texts])).size >= MIN_TEXTS
      && other.reduce((n, [, e]) => n + e.uses, 0) >= printed.get(f).uses * MIN_OTHER_SHARE;
  };
  // The plural of mai is mostly the word mais, whose own spellings are then other words too.
  const plurals = frenchPlurals(lemma);
  const otherPlurals = plurals.filter(isOther);
  for (const p of plurals) if (!otherPlurals.includes(p)) own.add(mainLemma(p));
  const { forms, overflow } = frenchRuleForms(lemma);
  for (const f of forms) searched.add(f.form);
  // LEM17's shares say nothing of a word that it lacks (romand), but romans is another word all the same.
  // So is a plural that is a dictionary form itself: mois is none of moi.
  const isTrap = (f) => {
    if (pairs.has(lemma)) return otherPlurals.includes(f.form) || (!plurals.includes(f.form) && (isOther(f.form) || isOtherToday(f.form)));
    if (plurals.includes(f.form)) return modern.has(f.form) && mainLemma(f.form) === f.form && printed.get(f.form).texts.size >= MIN_TEXTS;
    return f.group === 'respell' && isOtherToday(f.form);
  };
  const other = [...forms, ...overflow].filter(isTrap).map((f) => f.form);
  if (other.length) traps.push([lemma, ...other].join('\t'));
}
save('french-lem17.tsv', lem17);
save('french-rule-traps.tsv', traps);

// Misread, sorte is forte: such a form finds the other word.
const misreadOnly = new Set(readFileSync(LONG_S_COUNTS, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split('\t'))
  .filter(([, early, late]) => late / ALL_RECORDS.late <= (early / ALL_RECORDS.early) * MAX_LATE_SHARE).map(([form]) => form));
const isWord = (f) => (printed.get(f)?.texts.size ?? 0) >= MIN_TEXTS || filedUnder.has(f) || (modern.has(f) && !misreadOnly.has(f));
const longSTraps = [...new Set([...searched].filter((w) => longSAsF(w) !== w).map(longSAsF).filter(isWord))].sort(byText);
save('french-long-s-traps.tsv', longSTraps);

// So that a search for raison or horlogerie, which have no old spelling, is known to be French.
const lemmas = [...pairs].flatMap(([lemma, { tagged }]) => {
  const texts = new Set([...tagged.values()].flatMap((e) => [...e.texts]));
  return [...(texts.size >= MIN_TEXTS ? [lemma, ...frenchPlurals(lemma)] : []), ...[...tagged].filter(([, e]) => e.texts.size >= MIN_TEXTS).map(([f]) => f)];
});
const known = new Set([...wiki.keys(), ...lem17.map((l) => l.split('\t', 1)[0])]);
const furtherWords = [...new Set(lemmas)].filter((w) => modern.has(w) && fits(w) && (longSKept(w) !== w || canElide(w)) && !known.has(w) && !GERMAN_TOO.has(w)).sort(byText);
save('french-words.tsv', furtherWords);
const wikiCount = [...wiki.values()].reduce((n, s) => n + s.size, 0);
console.error(`Wikisource: ${wikiCount} spellings of ${wiki.size} words; LEM17: ${count} of ${lem17.length}; ${traps.length} words with traps; ${longSTraps.length} f-forms that are words; ${furtherWords.length} further words`);
