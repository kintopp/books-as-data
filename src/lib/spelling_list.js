// Printed spellings of a modern word, from the word lists in src/data/ (sources and
// licences: src/data/NOTICE.md). Each list is read on first use, so that a session that
// needs none pays nothing.

import { readFileSync } from 'node:fs';
import { SPELLING_LIST_SURE_TEXTS, SPELLING_LIST_SURE_PCT } from '../config.js';

const FILES = Object.freeze({
  de: Object.freeze({ lists: { dtak: 'german-spellings.tsv' }, traps: 'german-rule-traps.tsv' }),
  fr: Object.freeze({
    lists: { lem17: 'french-lem17.tsv', wikisource: 'french-wikisource.tsv' }, traps: 'french-rule-traps.tsv',
  }),
});
const LATIN_FILE = 'latin-spellings.tsv';
const FRENCH_WORDS = 'french-words.tsv';
const LONG_S_TRAPS = Object.freeze({ la: 'latin-long-s-traps.tsv', fr: 'french-long-s-traps.tsv', it: 'italian-long-s-traps.tsv', en: 'english-long-s-traps.tsv' });

/** The word lists, as they appear in a form's `origin`. */
export const LIST_NAMES = Object.freeze([...Object.values(FILES).flatMap((f) => Object.keys(f.lists)), 'latin', 'liita']);

const swiss = (word) => word.replaceAll('ß', 'ss');

// word -> the rest of its line; split only when the word is asked for.
function readTable(name) {
  const table = new Map();
  for (const line of readFileSync(new URL(`../data/${name}`, import.meta.url), 'utf8').split('\n')) {
    const tab = line.indexOf('\t');
    if (line) table.set(tab < 0 ? line : line.slice(0, tab), tab < 0 ? '' : line.slice(tab + 1));
  }
  return table;
}

const loaded = new Map();
function load(language) {
  if (!loaded.has(language)) {
    const lists = Object.entries(FILES[language].lists).map(([origin, file]) => ({ origin, words: readTable(file) }));
    const twins = new Map();
    for (const { words } of lists) for (const word of words.keys()) if (/ß|ss/.test(word)) twins.set(swiss(word), word);
    loaded.set(language, { lists, traps: readTable(FILES[language].traps), twins });
  }
  return loaded.get(language);
}

const isUpper = (word) => word.charAt(0) !== word.charAt(0).toLowerCase();
const capitalise = (form) => form.charAt(0).toUpperCase() + form.slice(1);

/**
 * What the lists know of `term`; forms take the term's initial case, commonest first.
 *
 * A German word without a line of its own is looked up as its ss/ß twin, which is then a form too:
 * Strasse gives Straße and its spellings. Masse and Maße each have a line, so neither gives the other.
 *
 * @returns {{forms: {form: string, origin: string, sure: boolean, ambiguous: boolean, rare: boolean}[], traps: Set<string>}}
 *   `sure`: common enough, and rarely another word; never true of a list without counts.
 *   `ambiguous`: often another word. `rare`: counted in few texts. `traps`: lower-case rule-made forms that mostly are another word.
 */
export function listedSpellings(term, language = 'de') {
  const { lists, traps, twins } = load(language);
  const word = term.normalize('NFC');
  const lower = word.toLowerCase();
  const known = lists.some(({ words }) => words.has(lower));
  const key = known || language !== 'de' ? lower : twins.get(swiss(lower)) ?? lower;
  const cased = (form) => (isUpper(word) ? capitalise(form) : form);
  const forms = lists.flatMap(({ origin, words }) => (words.get(key)?.split('\t') ?? []).filter(Boolean).map((field) => {
    const [form, texts, pct] = field.split(':');
    const ambiguous = Number(pct) < SPELLING_LIST_SURE_PCT;
    return {
      form, origin, ambiguous,
      sure: !ambiguous && Number(texts) >= SPELLING_LIST_SURE_TEXTS,
      rare: Number(texts) < SPELLING_LIST_SURE_TEXTS,
    };
  }));
  if (key !== lower) forms.unshift({ form: key, origin: lists[0].origin, sure: true, ambiguous: false, rare: false });
  return {
    forms: forms.filter((f) => f.form !== lower).map((f) => ({ ...f, form: cased(f.form) })),
    traps: new Set(traps.get(key)?.split('\t')),
  };
}

let frenchWords;

/** Whether the German or the French lists have `word`; for French, also common words without an old spelling that have a long s or take l'. */
export function isListed(word, language) {
  const key = word.normalize('NFC').toLowerCase();
  if (load(language).lists.some(({ words }) => words.has(key))) return true;
  if (language !== 'fr') return false;
  frenchWords ??= readTable(FRENCH_WORDS);
  return frenchWords.has(key);
}

/** The key of a Latin word: j and i, v and u, and the ligatures are one spelling. */
export const latinKey = (word) => word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replaceAll('æ', 'ae').replaceAll('œ', 'oe').replaceAll('j', 'i').replaceAll('v', 'u');

let latin;
// Marks the dictionary forms that the word at the start of the line can be an ending of.
const NAMES = '>';
const latinGroups = (key) => {
  latin ??= readTable(LATIN_FILE);
  return latin.get(key)?.split('\t') ?? [];
};

/**
 * The Latin list's spellings of `term` (a dictionary form), each with its endings as printed.
 * The first group is the term's own spelling, `kind` "own". `sure` is false for a spelling that
 * only a rule made, for forms that are also, or more often, those of another word, and for
 * endings on a stem that no source confirms.
 * @returns {{forms: string[], kind: 'own'|'listed'|'rule', sure: boolean}[]} the commonest form first
 */
export function latinSpellings(term) {
  const word = term.normalize('NFC');
  return latinGroups(latinKey(word)).filter((group) => !group.startsWith(NAMES)).map((group) => {
    const [mark, stem, endings] = group.split(':');
    const forms = endings.split(',').map((e) => stem + e);
    return {
      forms: isUpper(word) ? forms.map(capitalise) : forms,
      kind: { '=': 'own', r: 'rule' }[mark.charAt(0)] ?? 'listed',
      sure: mark === '=' || mark === 'l',
    };
  });
}

/** A lower-case word as OCR gives it from roman type: every s but a final one was printed ſ and is read as f. */
export const longSAsF = (word) => word.replace(/s(?!$)/g, 'f');

/** The same French or Latin word where the OCR kept the ſ; also for an initial S, since search folds case. */
export const longSKept = (word) => word.replace(/[sS](?=\p{L})/gu, 'ſ');

/** The same word with ae and oe set as one letter each, which the full text keeps apart from two. */
export const withLigatures = (word) => word.replaceAll('ae', 'æ').replaceAll('oe', 'œ').replaceAll('Ae', 'Æ').replaceAll('Oe', 'Œ');

const longSTraps = new Map();

/**
 * The f-forms of all `forms`, without those that are words of the language themselves (fero for sero).
 * @param {string[]} forms  printed strings of one word
 * @param {'la'|'fr'|'it'|'en'} language
 * @returns {string[]}
 */
export function longSMisread(forms, language) {
  if (!longSTraps.has(language)) longSTraps.set(language, readTable(LONG_S_TRAPS[language]));
  const words = longSTraps.get(language);
  const made = forms.map((form) => [form, form.toLowerCase()]).filter(([, lower]) => longSAsF(lower) !== lower && !words.has(longSAsF(lower)))
    .map(([form, lower]) => (isUpper(form) ? capitalise(longSAsF(lower)) : longSAsF(lower)));
  return [...new Set(made)];
}

let italian;

/**
 * What the Italian lists know of a lower-case `word`: its plurals where no rule gives them (null: ask the
 * rules), the rule-made forms that are another word (parti for parto), and the spellings that no rule makes,
 * each with its plurals (spagnuolo, spagnuoli).
 * @returns {{plurals: string[]|null, traps: Set<string>, spellings: string[][]}}
 */
export function italianFacts(word) {
  italian ??= { plurals: readTable('italian-plurals.tsv'), traps: readTable('italian-rule-traps.tsv'), spellings: readTable('italian-spellings.tsv') };
  const fields = (table) => table.get(word)?.split('\t').filter(Boolean);
  return { plurals: fields(italian.plurals) ?? null, traps: new Set(fields(italian.traps)), spellings: (fields(italian.spellings) ?? []).map((f) => f.split(',')) };
}

let latinIndex;

/**
 * The dictionary forms that a Latin `term` can be an ending of, sorted. For a term that has spellings
 * of its own these are other, likelier readings (deus for deum). The list names them where there are
 * several; else only an ending that is surely the word's own counts: agere would else lead to ager.
 * @returns {string[]}
 */
export function latinHeadwords(term) {
  const word = term.normalize('NFC');
  const key = latinKey(word);
  const groups = latinGroups(key);
  const names = groups.find((group) => group.startsWith(NAMES));
  if (!latinIndex) {
    latinIndex = new Map();
    for (const [head, line] of latin) {
      const [mark, stem, endings] = line.split('\t', 1)[0].split(':');
      for (const form of mark === '=' ? new Set(endings.split(',').map((e) => latinKey(stem + e))) : []) {
        if (!latin.has(form)) latinIndex.set(form, head);
      }
    }
  }
  const heads = names ? names.split(':')[2].split(',') : groups.length ? [] : [latinIndex.get(key)].filter(Boolean);
  return heads.map((h) => (isUpper(word) ? capitalise(h) : h));
}
