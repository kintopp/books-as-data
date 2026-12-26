#!/usr/bin/env node
// Builds src/data/latin-spellings.tsv and latin-long-s-traps.tsv. Run by hand, never by the build or by CI.
//
//   node scripts/build-spellings-la.mjs <lila_db.sql.gz> <whitakers-words> <noscemus> [--out DIR] [--until YEAR]
//
// <lila_db.sql.gz>   dump of the LiLa Lemma Bank, https://github.com/CIRCSE/LiLa_Lemma-Bank
// <whitakers-words>  checkout of https://github.com/mk270/whitakers-words (DICTLINE.GEN, INFLECTS.LAT)
// <noscemus>         folder with the unpacked texts of https://zenodo.org/records/15040256
//                    (unpack with `python3 -m zipfile -e`: unzip fails on some file names)
// latin-words.tsv   beside this script: scholarly words that both sources lack, with endings, by hand
// latin-words-law-church.tsv  words of theology and law with the prints that have them: offered for checking
// --until YEAR       read only texts printed up to that year: for scoring on later ones
//
// LiLa and Whitaker say which spellings belong to a word and how it is declined, and one-letter
// rules add regular ones. The texts then decide which of all these forms is kept, and give its
// printed string: full text tells j from i and v from u, which both sources fold or mix.

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { gunzipSync } from 'node:zlib';
import { latinKey, longSAsF } from '../src/lib/spelling_list.js';
import { SPELLING_TERM_MIN_LEN, SPELLING_TERM_MAX_LEN } from '../src/config.js';

const YEARS = [1500, 1899];
// The library's own period, whose j, i, v and u count beside those of all texts together.
const LATE = 1700;
const MIN_AUTHORS = 3;
// A printed string or an ending rarer than this share of its form or group is a misreading or not worth a search term.
const MIN_STRING_SHARE = 0.05;
const MIN_ENDING_SHARE = 0.005;
const MAX_ENDINGS = 14;
// A rule-made spelling needs this share of the word's uses, and either the dictionary form or this many endings.
const MIN_RULE_SHARE = 0.002;
const MIN_RULE_ENDINGS = 4;
// One changed letter in a shorter word gives another word more often than not.
const MIN_RULE_LETTERS = 4;
// From this share of its uses on that another word could claim, a spelling needs a look.
const MAX_OTHER_SHARE = 0.2;
// A word rarer than this share of the likeliest one is not named for an ending that both take.
const MIN_RIVAL_SHARE = 0.02;
// The texts are scientific and use the words of law and church (reus, testator) far less than other books.
const MIN_LAW_CHURCH_SHARE = 0.002;
// Of two nouns of one dictionary form (frons: leaf, forehead) one is taken to be meant only if its own
// endings are this many times as common. Between a noun and an adjective (contractus) it is the noun,
// unless the adjective is that much commoner (distinctus).
const MAIN_NOUN_RATIO = 3;
const MAIN_ADJECTIVE_RATIO = 20;

// Spellings that fold alike may be one word: ae/oe/e, y/i, h, ti/ci, doubled letters …
const fold = (key) => key.replace(/ae|oe/g, 'e').replaceAll('y', 'i').replaceAll('ph', 'f').replaceAll('h', '')
  .replace(/t(?=i[aeiou])/g, 'c').replace(/mp(?=[tsn])/g, 'm').replaceAll('mn', 'n').replaceAll('xs', 'x').replace(/(.)\1/g, '$1');

// Folds the regular differences of prefixes and Greek endings as well (inmensus, adpono, exsanguis, tonos).
const regular = (key) => fold(key.replace(/^in(?=[mlrpb])/, (_, i, w) => (/[pbm]/.test(w[2]) ? 'im' : `i${w[2]}`))
  .replace(/^ad(?=[pcgflnrst])/, (_, i, w) => `a${w[2]}`).replace(/^exs/, 'ex').replace(/o(?=[ns]$)/, 'u').replace(/n$/, 'm'));
// Shorter words are too often one letter from another word to be used unread.
const MIN_SURE_LETTERS = 5;

// ---- the texts ----------------------------------------------------------------------

// printed string -> { uses, late, authors }, for tokens that fold like a known form
function countTexts({ files, folds }) {
  const known = new Set(folds);
  const out = new Map();
  for (const { file, author, year } of files) {
    const text = readFileSync(file, 'utf8').replace(/[¬\-=⸗]\s*\n\s*(?=[a-zæœ])/g, '');
    const inText = new Map();
    for (const [w] of text.matchAll(/\p{L}{3,}/gu)) inText.set(w, (inText.get(w) ?? 0) + 1);
    for (const [w, uses] of inText) {
      // A capital marks a name or a sentence; names collide with common words.
      if (w[0] !== w[0].toLowerCase()) continue;
      const printed = w.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ſ', 's').replaceAll('æ', 'ae').replaceAll('œ', 'oe');
      if (!known.has(fold(latinKey(printed)))) continue;
      const e = out.get(printed) ?? { uses: 0, late: 0, authors: new Set() };
      e.uses += uses;
      if (year >= LATE) e.late += uses;
      e.authors.add(author);
      out.set(printed, e);
    }
  }
  return out;
}

async function readTexts(dir, until, folds) {
  const files = readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.txt')).sort().flatMap((f) => {
    const year = Number([...f.matchAll(/(1[4-9]\d\d)(?:-\d+)?_pdf/g)].at(-1)?.[1]);
    return year >= YEARS[0] && year <= until ? [{ file: join(dir, f), year, author: basename(f).split('_-_')[0] }] : [];
  });
  const n = Math.min(6, availableParallelism());
  const parts = await Promise.all(Array.from({ length: n }, (_, k) => new Promise((ok, fail) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { files: files.filter((_f, i) => i % n === k), folds } });
    worker.once('message', ok);
    worker.once('error', fail);
  })));
  const total = new Map();
  for (const part of parts) {
    for (const [w, { uses, late, authors }] of part) {
      const e = total.get(w);
      if (!e) total.set(w, { uses, late, authors });
      else { e.uses += uses; e.late += late; for (const a of authors) e.authors.add(a); }
    }
  }
  const byKey = new Map();
  for (const [w, { uses, late, authors }] of total) {
    if (authors.size < MIN_AUTHORS) continue;
    const key = latinKey(w);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push([w, uses, late]);
  }
  for (const [key, strings] of byKey) {
    const uses = strings.reduce((s, [, u]) => s + u, 0);
    const late = strings.reduce((s, [, , l]) => s + l, 0);
    const kept = strings.filter(([, u, l]) => u >= uses * MIN_STRING_SHARE || (l && l >= late * MIN_STRING_SHARE));
    // The commonest of the library's period first.
    byKey.set(key, { uses, strings: kept.sort((a, b) => b[2] - a[2] || b[1] - a[1]).map(([w, u]) => [w, u]) });
  }
  return { byKey, texts: files.length };
}

// ---- LiLa ---------------------------------------------------------------------------

const ENDINGS = Object.fromEntries(Object.entries({
  n1: 'a ae am arum as is', n2: 'us i o um orum os is e', n2n: 'um i o a orum is', n4: 'us ui um u uum ibus', n5: 'es ei em e erum ebus',
  n6: 'us a um i ae o am os as orum arum is e', n7: 'is e i em es ia ium ibus', n3: 'is i em e es um ibus ium', n3n: 'is i e a um ibus', n3i: 'is i ia ium ibus',
}).map(([k, v]) => [k, v.split(' ')]));
// Third declension: how the dictionary form ends, and how its stem then may.
const STEMS = [
  ['io', 'ion'], ['tas', 'tat'], ['tudo', 'tudin'], ['go', 'gin'], ['do', 'din'], ['or', 'or'], ['ns', 'nt'], ['rs', 'rt'], ['ex', 'ic', 'eg'],
  ['ix', 'ic', 'ig'], ['ax', 'ac'], ['ox', 'oc'], ['ux', 'uc', 'ug'], ['men', 'min'], ['us', 'or', 'er', 'ut', 'ur'], ['is', '', 'id'],
  ['es', '', 'it', 'et'], ['er', 'er', 'r'], ['ps', 'p'], ['al', 'al'], ['ar', 'ar'], ['o', 'on', 'in'], ['ma', 'mat'], ['as', 'at', 'ad'],
  ['os', 'ot', 'or'], ['ys', 'y'], ['el', 'el'], ['ur', 'ur', 'or'],
];
// How far a form is known to belong to its word: by a stem picked from several, by an
// ending the word seldom takes, or plainly.
const [GUESSED, SELDOM, PLAIN] = [0, 1, 2];
const addForm = (forms, form, grade) => forms.set(form, Math.max(grade, forms.get(form) ?? GUESSED));
const addForms = (into, forms) => { for (const [f, grade] of forms) addForm(into, f, grade); };

// pattern (class, stem, ending) -> [form, grade]. The same pattern in two spellings of a word is the same form.
function decline(word, category, gender) {
  const k = category.startsWith('n2n') ? 'n2n' : category.slice(0, 2);
  const forms = new Map([['', [word, PLAIN]]]);
  const add = (stems, kind) => stems.forEach((stem, i) => ENDINGS[kind].forEach((e) => {
    const seldom = kind === 'n3' && e === 'ium';
    forms.set([kind, word.slice(-2), i, e].join(), [stem + e, stems.length > 1 ? GUESSED : seldom ? SELDOM : PLAIN]);
  }));
  const cut = (n) => word.slice(0, -n);
  if (k === 'n1' && word.endsWith('a')) add([cut(1)], k);
  else if ((k === 'n2' || k === 'n6') && word.endsWith('us')) add([cut(2)], k);
  else if ((k === 'n2' || k === 'n6') && word.endsWith('er')) add([word, `${cut(2)}r`], k);
  else if (k === 'n2n' && word.endsWith('um')) add([cut(2)], k);
  else if (k === 'n4' && word.endsWith('us')) add([cut(2)], k);
  else if (k === 'n5' && word.endsWith('es')) add([cut(2)], k);
  else if (k === 'n7' && word.endsWith('is')) add([cut(2)], k);
  else if (k === 'n3' || k === 'n7') {
    const [end, ...stems] = STEMS.find(([e]) => word.endsWith(e)) ?? [];
    const neuter = /^a[lr]$/.test(end) ? 'n3i' : 'n3n';
    const kind = k === 'n7' ? 'n7' : gender === 'n' ? neuter : 'n3';
    if (end) add(stems.map((s) => cut(end.length) + s), kind);
  }
  return forms;
}

function readLila(file) {
  const spellings = new Map();
  const lemmas = [];
  for (const line of gunzipSync(readFileSync(file)).toString('utf8').split('\n')) {
    if (line.startsWith('INSERT INTO `lemma_wr`')) {
      for (const [, id, w] of line.matchAll(/\((\d+),'((?:[^'\\]|\\.)*)','[^']*'\)/g)) {
        if (!spellings.has(id)) spellings.set(id, new Set());
        spellings.get(id).add(latinKey(w));
      }
    } else if (line.startsWith('INSERT INTO `lemma`')) {
      for (const [, id, category, gender, label, pos] of line.matchAll(
        /\((\d+),(?:NULL|'([^']*)'),(?:NULL|'([^']*)'),(?:NULL|'[^']*'),(?:NULL|'[^']*'),'((?:[^'\\]|\\.)*)',(?:NULL|'[^']*'),'(\w+)','[^']*',\d+\)/g,
      )) lemmas.push({ id, category: category ?? '', gender, head: latinKey(label), pos });
    }
  }
  const plain = (w) => /^[a-z]+$/.test(w);
  return lemmas.filter((l) => plain(l.head)).map((l) => ({
    ...l, spellings: new Set([l.head, ...spellings.get(l.id) ?? []].filter(plain)),
  }));
}

// Words written by hand: their endings are given, so none is guessed.
const readWords = (file) => readFileSync(file, 'utf8').trim().split('\n').filter((l) => !l.startsWith('#')).map((line) => {
  const [cls, endings, ...stems] = line.split('\t');
  return { cls, spellings: stems.map((stem) => endings.split(' ').map((e) => stem + e)) };
});

const readSourced = (file) => readFileSync(file, 'utf8').trim().split('\n').filter((l) => !l.startsWith('#')).map((line) => {
  const [head, mark, forms] = line.split('\t');
  return { head, mark, forms: forms.split(' ').flatMap((f) => [f, f.replaceAll('j', 'i')]) };
});

// ---- Whitaker's Words ---------------------------------------------------------------

// key -> the form with v and j where they are consonants, as Whitaker writes them
const withConsonants = new Map();
// For a word he lacks: u before a vowel, and at the start or after a vowel, is v; i at the start is j.
// A letter so changed is no vowel to the next one (iuuenis, uulnus).
const guessConsonants = (key) => [...key].reduce((form, c, i) => {
  const free = /^$|[aeiouy]$/.test(form) && /[aeiouy]/.test(key[i + 1] ?? '');
  return form + (free && c === 'u' ? 'v' : free && c === 'i' && i === 0 ? 'j' : c);
}, '');
// The letters of 1700-1899 for a form that the texts, mostly older, may show with u and i only.
function modernPrint(key) {
  const form = withConsonants.get(key) ?? guessConsonants(key);
  return /[vj]/.test(form) ? [form, form.replaceAll('j', 'i')] : [];
}

function readWhitaker(dir) {
  const inflections = { N: [], ADJ: [], PRON: [], V: [], VPAR: [] };
  // How many fields follow the declension before the stem number.
  const tags = { N: 3, ADJ: 4, PRON: 3, V: 5, VPAR: 6 };
  for (const line of readFileSync(join(dir, 'INFLECTS.LAT'), 'latin1').split('\n')) {
    const p = line.split('--')[0].trim().split(/\s+/);
    if (!(p[0] in tags)) continue;
    const rest = p.slice(3 + tags[p[0]]);
    const ending = Number(rest[1]) ? rest[2] : '';
    if (ending.length !== Number(rest[1])) throw new Error(`INFLECTS.LAT: ${line}`);
    // In print animad is half of animadvertere, never the old ablative.
    if (p[0] === 'N' && ending === 'ad') continue;
    inflections[p[0]].push({ decl: p[1], variant: p[2], tag: p.slice(3, 3 + tags[p[0]]), stem: Number(rest[0]), ending, common: rest.at(-1) === 'A' });
  }
  const entries = [];
  for (const line of readFileSync(join(dir, 'DICTLINE.GEN'), 'latin1').split('\n')) {
    const stems = [0, 19, 38, 57].map((i) => line.slice(i, i + 19).trim()).map((s) => (s === 'zzz' ? '' : s));
    const [pos, decl, variant, kind] = line.slice(76).trim().split(/\s+/);
    // Age, area, region, frequency, source: the area is L for law, E for the church.
    const lawOrChurch = /^. [LE] /.test(line.slice(100));
    if (!stems[0] || !pos) continue;
    const forms = new Map();
    let head;
    for (const t of { N: ['N'], ADJ: ['ADJ'], PRON: ['PRON'], V: ['V', 'VPAR'] }[pos] ?? []) {
      for (const x of inflections[t]) {
        if ((x.decl !== decl && x.decl !== '0') || (x.variant !== variant && x.variant !== '0')) continue;
        let { stem } = x;
        if (pos === 'N') {
          const g = x.tag[2];
          if (stem > 2 || (g !== 'X' && kind !== 'X' && g !== kind && !(g === 'C' && 'MF'.includes(kind)) && !(kind === 'C' && 'MF'.includes(g)))) continue;
        } else if (pos === 'ADJ') {
          if (['POS', 'COMP', 'SUPER'].includes(kind) && x.tag[3] !== kind) continue;
          if (kind === 'COMP' || kind === 'SUPER') stem = 1;
        }
        if (!stems[stem - 1]) continue;
        const form = latinKey(stems[stem - 1] + x.ending);
        addForm(forms, form, x.common ? PLAIN : SELDOM);
        if (pos === 'N' || pos === 'ADJ') withConsonants.set(form, (stems[stem - 1] + x.ending).toLowerCase());
        const nominative = x.tag[0] === 'NOM' && x.tag[1] === 'S' && (pos === 'N' ? x.common : 'MCX'.includes(x.tag[2]) && x.tag[3] === (kind === 'X' ? 'POS' : kind));
        if ((pos === 'N' || pos === 'ADJ') && nominative) head ??= form;
      }
    }
    if (!forms.size) stems.filter(Boolean).forEach((s) => addForm(forms, latinKey(s), PLAIN));
    entries.push({ head: head ?? latinKey(stems[0]), pos, forms, lawOrChurch, meaning: line.slice(110).trim() });
  }
  return entries;
}
// Two entries that translate alike are one word in two spellings; anus and annus are not.
const senses = (meaning) => new Set(meaning.toLowerCase().match(/[a-z]{4,}/g) ?? []);
const sameMeaning = (a, b) => {
  const [x, y] = [senses(a), senses(b)];
  return x.intersection(y).size * 2 >= Math.min(x.size, y.size) && x.intersection(y).size > 0;
};

/**
 * The words that share the dictionary form `head`, each as a map form -> grade. Whitaker gives a noun
 * with several senses as several entries of the same endings: those are one word, and so is an
 * adjective with the noun that takes no endings but its own (omnis: every, everyone).
 */
function wordsOfHead(entries, lilaOnly) {
  const out = [];
  const within = (a, b) => [...a].every(([f, grade]) => grade !== PLAIN || b.has(f));
  for (const { cls, forms, meaning } of entries) {
    const same = out.find((w) => w.cls === cls && (cls === 'A' || w.meanings.some((m) => sameMeaning(m, meaning))
      || (within(forms, w.forms) && within(w.forms, forms))));
    if (same) {
      addForms(same.forms, forms);
      same.meanings.push(meaning);
    } else out.push({ cls, forms: new Map(forms), meanings: [meaning], known: true });
  }
  const adjective = out.find((w) => w.cls === 'A');
  for (const noun of adjective ? out.filter((w) => w.cls === 'N' && within(w.forms, adjective.forms)) : []) out.splice(out.indexOf(noun), 1);
  // Whitaker knows filius as a noun only: the adjective is LiLa's, and what it shares with filia is hers.
  return [...out, ...lilaOnly.map((w) => ({ cls: w.cls, forms: w.own, meanings: [], known: false }))];
}

/**
 * Which forms of `head` belong to one of its words only, by word, and which of these are not to be
 * used unread since that word may not be the one meant.
 * @returns {{cls: string, forms: Set<string>, known: boolean, rivalled: boolean}[]} the words in doubt;
 *   `rivalled`: no other word of this form is the one mostly meant
 */
function wordsInDoubt(head, words, { usesOf, isOtherNoun, isNoNoun }) {
  const only = words.map(() => new Set());
  for (const form of new Set(words.flatMap((w) => [...w.forms.keys()]))) {
    if (form === head || !usesOf(form)) continue;
    const best = Math.max(...words.map((w) => w.forms.get(form) ?? -1));
    const of = words.flatMap((w, i) => (w.forms.get(form) === best ? [i] : []));
    if (of.length === 1) only[of[0]].add(form);
  }
  // Sine is a preposition far more often than the vocative of sinus.
  const uses = only.map((forms) => [...forms].reduce((n, f) => n + (isNoNoun(f) ? 0 : usesOf(f)), 0));
  const rivals = words.flatMap((w, i) => (w.known && only[i].size ? [i] : []));
  const ratio = (a, b) => (a.cls === b.cls ? MAIN_NOUN_RATIO : a.cls === 'A' ? MAIN_ADJECTIVE_RATIO : 1 / MAIN_ADJECTIVE_RATIO);
  const main = rivals.find((i) => rivals.every((j) => i === j || uses[i] > ratio(words[i], words[j]) * uses[j]));
  return words.flatMap(({ cls, known }, i) => {
    const forms = known ? only[i] : new Set([...only[i]].filter(isOtherNoun));
    return forms.size && i !== main && (!known || rivals.length > 1) ? [{ cls, forms, known, rivalled: known && main === undefined }] : [];
  });
}

// ---- one-letter rules ---------------------------------------------------------------

const PAIRS = [['ae', 'e'], ['ae', 'oe'], ['oe', 'e'], ['i', 'y'], ['t', 'th'], ['c', 'ch'], ['ph', 'f'], ['r', 'rh'], ['ti', 'ci'], ['mpt', 'mt'], ['n', 'mn'],
  ...[...'lmnprstcf'].map((c) => [c, c + c])];
const SUBSTITUTIONS = [...PAIRS, ...PAIRS.map(([a, b]) => [b, a]), ['mps', 'ms']];
// Each spelling a rule makes of `head`, with the function that respells its other forms the same way.
function* ruleSpellings(head) {
  for (const [from, to] of SUBSTITUTIONS) {
    for (let i = head.indexOf(from); i >= 0; i = head.indexOf(from, i + 1)) {
      const start = head.slice(0, i + from.length);
      yield (form) => (form.startsWith(start) ? head.slice(0, i) + to + form.slice(start.length) : null);
    }
  }
  if (/^[aeiou]/.test(head)) yield (form) => `h${form}`;
  if (head.startsWith('h')) yield (form) => form.slice(1);
}

// ---- the list -----------------------------------------------------------------------

async function main() {
  const { values: opts, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '../src/data') },
      until: { type: 'string', default: String(YEARS[1]) },
    },
  });
  if (positionals.length !== 3) {
    console.error('usage: build-spellings-la.mjs <lila_db.sql.gz> <whitakers-words> <noscemus> [--out DIR] [--until YEAR]');
    process.exit(2);
  }
  const lila = readLila(positionals[0]);
  const whitaker = readWhitaker(positionals[1]);

  // Every word by class and dictionary form: noun and adjective of one form are two words.
  const words = new Map();
  const wordOf = (cls, head) => {
    const id = `${cls} ${head}`;
    if (!words.has(id)) words.set(id, { cls, head, own: new Map([[head, PLAIN]]), listed: new Map(), entry: false });
    return words.get(id);
  };
  const addAll = (set, forms) => { for (const f of forms) set.add(f); };
  const listed = (word, spelling, forms) => {
    if (spelling === word.head) return;
    if (!word.listed.has(spelling)) word.listed.set(spelling, new Map([[spelling, PLAIN]]));
    addForms(word.listed.get(spelling), forms);
  };
  const CLASS = { NOUN: 'N', ADJ: 'A', N: 'N' };
  const inWhitaker = new Map();
  for (const e of whitaker) {
    if (e.pos !== 'N' && e.pos !== 'ADJ') continue;
    e.cls = e.pos === 'N' ? 'N' : 'A';
    const id = `${e.cls} ${e.head}`;
    if (!inWhitaker.has(id)) inWhitaker.set(id, new Map());
    addForms(inWhitaker.get(id), e.forms);
  }
  // Whitaker names the stems of a word. LiLa gives its class only, so a spelling that Whitaker
  // lacks follows one that he has, and of several possible stems none is sure without that.
  const declineLila = (l) => {
    const cls = CLASS[l.pos];
    const patterns = new Map([...l.spellings].map((s) => [s, decline(s, l.category, l.gender)]));
    const attested = new Map();
    for (const [s, forms] of patterns) {
      const known = inWhitaker.get(`${cls} ${s}`);
      for (const [pattern, [form]] of known ? forms : []) if (known.has(form)) addForm(attested, pattern, known.get(form));
    }
    return new Map([...patterns].map(([s, forms]) => [s, inWhitaker.get(`${cls} ${s}`)
      ?? new Map([...forms].map(([pattern, [form, grade]]) => [form, attested.get(pattern) ?? grade]))]));
  };
  for (const l of lila) {
    if (!(l.pos === 'NOUN' || l.pos === 'ADJ')) continue;
    const declined = declineLila(l);
    // Each spelling can be asked for, and then has the others as its variants.
    for (const head of l.spellings) {
      const word = wordOf(CLASS[l.pos], head);
      word.entry ||= head === l.head;
      addForms(word.own, declined.get(head));
      for (const s of l.spellings) listed(word, s, declined.get(s));
    }
  }
  // Read by hand as one word: chymia and chemia fold apart.
  const vetted = new Set();
  for (const { cls, spellings } of readWords(fileURLToPath(new URL('latin-words.tsv', import.meta.url)))) {
    for (const forms of spellings) {
      const word = wordOf(cls, forms[0]);
      word.entry = true;
      addForms(word.own, forms.map((f) => [f, PLAIN]));
      for (const other of spellings) {
        listed(word, other[0], other.map((f) => [f, PLAIN]));
        vetted.add(`${forms[0]} ${other[0]}`);
      }
    }
  }
  const byFold = new Map();
  const byHead = new Map();
  for (const e of whitaker) {
    if (!e.cls) continue;
    const word = wordOf(e.cls, e.head);
    word.entry = true;
    addForms(word.own, e.forms);
    byHead.set(e.head, [...byHead.get(e.head) ?? [], e.meaning]);
    const id = `${e.cls} ${fold(e.head)}`;
    byFold.set(id, [...byFold.get(id) ?? [], e]);
  }
  for (const group of byFold.values()) {
    for (const a of group) for (const b of group) {
      if (a.head !== b.head && sameMeaning(a.meaning, b.meaning)) listed(wordOf(a.cls, a.head), b.head, b.forms);
    }
  }

  // LiLa links palma with parma and odium with odeum: Whitaker translates them as two words.
  const twoWords = (a, b) => byHead.has(a) && byHead.has(b) && !byHead.get(a).some((x) => byHead.get(b).some((y) => sameMeaning(x, y)));
  const confirmed = (a, b) => byHead.has(a) && byHead.has(b) && !twoWords(a, b);
  const sure = (a, b) => Math.min(a.length, b.length) >= MIN_SURE_LETTERS && !twoWords(a, b) && (regular(a) === regular(b) || confirmed(a, b));

  const folds = new Set();
  for (const w of words.values()) for (const forms of [w.own, ...w.listed.values()]) for (const f of forms.keys()) folds.add(fold(f));
  console.error(`${words.size} words, ${folds.size} folded forms; reading the texts …`);
  const { byKey, texts } = await readTexts(positionals[2], Number(opts.until), [...folds]);
  const usesOf = (form) => byKey.get(form)?.uses ?? 0;

  // form -> the dictionary forms it can belong to, verbs and the rest included
  const owners = new Map();
  const own = (form, head) => {
    if (!byKey.has(form)) return;
    if (!owners.has(form)) owners.set(form, new Set());
    owners.get(form).add(head);
  };
  for (const w of words.values()) for (const [f, grade] of w.own) if (grade !== GUESSED) own(f, w.head);
  for (const e of whitaker) for (const f of e.forms.keys()) own(f, e.head);
  for (const l of lila) for (const s of l.spellings) own(s, l.head);

  // How common a word is: its dictionary form, or the forms that can only be its own.
  const alone = new Map();
  for (const [form, heads] of owners) {
    if (heads.size === 1) for (const h of heads) alone.set(h, (alone.get(h) ?? 0) + usesOf(form));
  }
  const weightOf = (head) => Math.max(usesOf(head), alone.get(head) ?? 0);

  // head -> its words whose own endings need a look
  const inDoubt = new Map();
  const entriesOf = Map.groupBy(whitaker.filter((e) => e.cls), (e) => e.head);
  const nounsOf = new Map();
  for (const e of whitaker) if (e.pos === 'N') for (const [f, grade] of e.forms) if (grade === PLAIN) nounsOf.set(f, (nounsOf.get(f) ?? new Set()).add(e.head));
  const noNouns = new Set(whitaker.filter((e) => !e.cls && e.pos !== 'V').flatMap((e) => [...e.forms.keys()]));
  for (const [head, entries] of entriesOf) {
    const lilaOnly = ['N', 'A'].filter((cls) => !entries.some((e) => e.cls === cls)).flatMap((cls) => words.get(`${cls} ${head}`) ?? []);
    const doubt = wordsInDoubt(head, wordsOfHead(entries, lilaOnly), {
      usesOf, isOtherNoun: (f) => [...nounsOf.get(f) ?? []].some((h) => h !== head), isNoNoun: (f) => noNouns.has(f),
    });
    if (doubt.length) inDoubt.set(head, doubt);
  }
  // Filiam is filia's, whatever LiLa's adjective filius says.
  const cedes = (head, form) => (inDoubt.get(head) ?? []).some((w) => !w.known && w.forms.has(form));

  const lines = new Map();
  let count = 0;
  for (const w of words.values()) {
    // LiLa also lists spellings of inscriptions (imperiom), which nobody looks up.
    if (!w.entry && !byKey.has(w.head)) continue;
    if (w.head.length < SPELLING_TERM_MIN_LEN || w.head.length > SPELLING_TERM_MAX_LEN) continue;
    const respellings = w.head.length < MIN_RULE_LETTERS ? [] : [...ruleSpellings(w.head)];
    // A listed spelling that a rule makes too declines like the word itself (hyems, hyeme).
    for (const respell of respellings) {
      const forms = w.listed.get(respell(w.head));
      if (forms) addForms(forms, [...w.own].map(([f, grade]) => [respell(f), grade]).filter(([f]) => f));
    }
    const taken = new Set(w.own.keys());
    const cluster = new Set([w.head, ...w.listed.keys()]);
    const groups = [];
    const addGroup = (mark, forms) => {
      const seen = [...forms].filter((f) => byKey.has(f));
      const uses = seen.reduce((n, f) => n + usesOf(f), 0);
      const printed = seen.filter((f) => usesOf(f) >= uses * MIN_ENDING_SHARE).flatMap((f) => byKey.get(f).strings)
        .sort((a, b) => b[1] - a[1]).slice(0, MAX_ENDINGS).map(([s]) => s);
      const strings = new Set(printed.flatMap((s) => [s, ...mark === 'r' ? [] : modernPrint(latinKey(s))]));
      if (printed.length) groups.push({ mark, uses, printed, strings: [...strings] });
    };
    // Litera and litis decline out of litus too, but in print they are littera and lis.
    // Caelo, a verb's dictionary form, is caelum's dative far more often: such a word counts only
    // with the forms that are its alone.
    const mine = weightOf(w.head);
    const rival = (h) => h !== w.head && (w.own.has(h) ? alone.get(h) ?? 0 : weightOf(h)) > mine;
    // Oratorium is a seldom form of orator, and a plain one of oratorius.
    const doubted = (forms, isRival) => new Set([...forms].filter(([f, grade]) => grade === GUESSED
      || [...owners.get(f) ?? []].some((h) => (isRival(h) && !cedes(h, f)) || (grade === SELDOM && !cluster.has(h)))).map(([f]) => f));
    const foreign = doubted(w.own, rival);
    foreign.delete(w.head);
    const certain = new Set(w.own.keys()).difference(foreign);
    const doubt = inDoubt.get(w.head) ?? [];
    addGroup('=', doubt.reduce((forms, d) => forms.difference(d.forms), certain));
    addGroup('=?', doubt.reduce((forms, d) => forms.difference(d.forms), foreign));
    for (const d of doubt) if (d.cls === w.cls) addGroup('=?', d.forms);
    // The other spellings of a word in doubt are in doubt with it, but for what its namesake shares.
    const namesake = words.get(`${w.cls === 'N' ? 'A' : 'N'} ${w.head}`);
    const allInDoubt = doubt.some((d) => d.cls === w.cls) && namesake && !doubt.some((d) => d.cls === namesake.cls && !d.rivalled);
    const unclaimed = (forms) => [...forms].filter((f) => !taken.has(f));
    // Coeli can be caelus as well as caelum, but so can caeli: no new doubt. Annus for anus is one,
    // and so is coeli for caeles, whose own caeli is already caelum's.
    const headFold = fold(w.head);
    const shared = new Set([...certain].flatMap((f) => [...owners.get(f) ?? []].map(fold)));
    const otherShare = (forms) => {
      const uses = forms.reduce((n, f) => n + usesOf(f), 0);
      const other = forms.filter((f) => [...owners.get(f) ?? []].some((h) => !cluster.has(h) && (fold(h) === headFold || !shared.has(fold(h)))));
      return other.reduce((n, f) => n + usesOf(f), 0) / (uses || 1);
    };
    for (const [spelling, declined] of w.listed) {
      const forms = unclaimed(declined.keys());
      addAll(taken, forms);
      const doubtful = doubted(declined, () => false);
      if (allInDoubt) for (const f of declined.keys()) if (!namesake.listed.get(spelling)?.has(f)) doubtful.add(f);
      const plain = forms.filter((f) => !doubtful.has(f));
      if (vetted.has(`${w.head} ${spelling}`) || (otherShare(plain) <= MAX_OTHER_SHARE && sure(w.head, spelling))) {
        addGroup('l', plain);
        addGroup('l?', forms.filter((f) => doubtful.has(f)));
      } else addGroup('l?', forms);
    }
    const ownUses = [...w.own.keys()].reduce((n, f) => n + usesOf(f), 0);
    for (const respell of respellings) {
      const forms = unclaimed(new Set([...w.own.keys()].map(respell).filter(Boolean)));
      const seen = forms.filter((f) => byKey.has(f));
      if ((seen.length < MIN_RULE_ENDINGS && !seen.includes(respell(w.head))) || twoWords(w.head, respell(w.head))) continue;
      if (seen.reduce((n, f) => n + usesOf(f), 0) < ownUses * MIN_RULE_SHARE) continue;
      // Litterae is no form of litus. Coecus has a dictionary entry of its own, yet is caecus.
      if (!seen.some((f) => [...owners.get(f) ?? [w.head]].some((h) => fold(h) === headFold))) continue;
      addAll(taken, forms);
      addGroup('r', forms);
    }
    if (groups.length < 2 && !(groups[0]?.printed.length > 1)) continue;
    count += groups.filter((g) => !g.mark.startsWith('=')).length;
    lines.set(w.head, [...lines.get(w.head) ?? [], ...groups]);
  }
  const written = ({ mark, strings }) => {
    let stem = strings[0];
    while (!strings.every((s) => s.startsWith(stem))) stem = stem.slice(0, -1);
    return `${mark}:${stem}:${strings.map((s) => s.slice(stem.length)).join(',')}`;
  };
  // A noun and an adjective of one dictionary form share a line, and what both have is written once.
  const merge = (groups) => {
    const taken = new Set();
    const ownStrings = [...new Set(groups.filter((g) => g.mark === '=').flatMap((g) => g.strings))];
    const rest = groups.filter((g) => g.mark !== '=').sort((a, b) => b.uses - a.uses);
    return [...ownStrings.length ? [{ mark: '=', strings: ownStrings }] : [], ...rest].flatMap(({ mark, strings }) => {
      const fresh = strings.filter((x) => !taken.has(x));
      addAll(taken, fresh);
      return fresh.length ? [written({ mark, strings: fresh })] : [];
    });
  };
  const table = new Map([...lines].map(([head, groups]) => [head, merge(groups)]));

  // These no text need have. A form that the texts did give stays where it is.
  const sourced = new Map();
  for (const { head, mark, forms } of readSourced(fileURLToPath(new URL('latin-words-law-church.tsv', import.meta.url)))) {
    const has = new Set((table.get(head) ?? []).flatMap((f) => { const [, stem, endings] = f.split(':'); return endings.split(',').map((e) => stem + e); }));
    const fresh = [...new Set(forms)].filter((f) => !has.has(f));
    if (fresh.length) table.set(head, [...table.get(head) ?? [], written({ mark: `${mark}?`, strings: fresh })]);
    if (mark === '=') for (const f of fresh) sourced.set(latinKey(f), (sourced.get(latinKey(f)) ?? new Set()).add(head));
  }

  // An ending of several words names them all: whoever asks for rei may mean res or reus.
  const [sureOf, plainOf, doubted] = [new Map(), new Map(), new Set()];
  const gradeOf = (head, form) => Math.max(...['N', 'A'].map((cls) => words.get(`${cls} ${head}`)?.own.get(form) ?? GUESSED));
  for (const [head, fields] of table) {
    for (const [mark, stem, endings] of fields.map((f) => f.split(':')).filter(([m]) => m.startsWith('='))) {
      for (const form of new Set(endings.split(',').map((e) => latinKey(stem + e)))) {
        // Igne can be called the vocative of ignus, but nobody means that.
        if (mark === '=?' && (gradeOf(head, form) !== PLAIN || cedes(head, form) || form === head.replace(/us$/, 'e'))) continue;
        const isOne = mark === '=' || inDoubt.get(head)?.some((d) => d.rivalled && d.forms.has(form));
        if (mark !== '=' && isOne) doubted.add(form);
        const of = isOne ? sureOf : plainOf;
        of.set(form, (of.get(form) ?? new Set()).add(head));
      }
    }
  }
  // What the list finds without a name: an ending that is surely one word's.
  const plainly = new Map([...sureOf].map(([form, heads]) => [form, heads.size === 1 && !doubted.has(form) ? [...heads][0] : null]));
  for (const [form, heads] of sourced) if (!sureOf.has(form)) sureOf.set(form, heads);
  const takes = (head, form) => gradeOf(head, form) > GUESSED && !cedes(head, form);
  const lawOrChurch = new Set(whitaker.filter((e) => e.lawOrChurch).map((e) => e.head));
  const ownForms = (head) => ['N', 'A'].flatMap((cls) => [...words.get(`${cls} ${head}`)?.own.keys() ?? []]);
  // The uses of `a` in forms that `b` does not take, for each use of `b`.
  const beside = (a, b) => {
    const [ofA, ofB] = [new Set(ownForms(a)), new Set(ownForms(b))];
    const sum = (forms) => [...forms].reduce((n, f) => n + usesOf(f), 0);
    return sum(ofA.difference(ofB)) / (sum(ofB) || 1);
  };
  const named = new Map();
  for (const [form, sureHeads] of sureOf) {
    const weigh = (h) => ([...sureHeads].some((s) => s !== h && takes(s, h)) ? alone.get(h) ?? 0 : weightOf(h));
    const most = Math.max(...[...sureHeads].map(weigh));
    // A word with a line of its own is looked up as it is, so only a likelier reading is worth a word.
    const rivals = table.has(form) ? [] : [...plainOf.get(form) ?? []].filter((h) => !sureHeads.has(h) && weigh(h) >= most * (lawOrChurch.has(h) ? MIN_LAW_CHURCH_SHARE : MIN_RIVAL_SHARE));
    const heads = [...sureHeads, ...rivals];
    // Primum is itself a form of primus: one word. Folium is one of folius too, but hardly anything else is.
    // Bellum and bellus are two words.
    const within = (h, x) => x !== h && takes(x, h) && !takes(h, x);
    const apart = heads.filter((h) => !heads.some((x) => (within(h, x) && sureHeads.has(x) && beside(x, h) >= MIN_RIVAL_SHARE && !twoWords(x, h))
      || (within(x, h) && beside(h, x) < MIN_RIVAL_SHARE)));
    const found = apart.filter((h) => h !== form).sort();
    if (table.has(form) ? found.length : found.length !== 1 || plainly.get(form) !== found[0]) named.set(form, found);
  }
  for (const [form, heads] of named) if (heads.length) table.set(form, [...table.get(form) ?? [], `>::${heads.join(',')}`]);

  const out = [...table].sort(([a], [b]) => (a < b ? -1 : 1)).map(([head, fields]) => [head, ...fields].join('\t'));
  writeFileSync(join(opts.out, 'latin-spellings.tsv'), `${out.join('\n')}\n`);

  // Misread, sero is fero: such a form finds the other word.
  const isWord = new Set([...whitaker.flatMap((e) => [...e.forms.keys()]), ...lila.flatMap((l) => [...l.spellings]), ...[...words.values()].flatMap((w) => [...w.own.keys()])]);
  const traps = new Set(out.flatMap((line) => line.split('\t').slice(1)).flatMap((field) => {
    const [mark, stem, endings] = field.split(':');
    return mark === '=' || mark === 'l' ? endings.split(',').map((e) => stem + e) : [];
  }).flatMap((form) => (longSAsF(form) !== form && isWord.has(latinKey(longSAsF(form))) ? [longSAsF(form)] : [])));
  writeFileSync(join(opts.out, 'latin-long-s-traps.tsv'), `${[...traps].sort().join('\n')}\n`);
  console.error(`${texts} texts: ${count} old spellings; ${lines.size} words`);
}

if (isMainThread) await main();
else parentPort.postMessage(countTexts(workerData));
