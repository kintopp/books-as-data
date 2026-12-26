// Printed spellings of a modern word, from the word lists in src/data/ (source and
// licence: src/data/NOTICE.md). Each list is read on first use, so that a session that
// needs none pays nothing.

import { readFileSync } from 'node:fs';
import { SPELLING_LIST_SURE_TEXTS, SPELLING_LIST_SURE_PCT } from '../config.js';

const FILES = Object.freeze({
  de: Object.freeze({ spellings: 'german-spellings.tsv', traps: 'german-rule-traps.tsv' }),
});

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
    const spellings = readTable(FILES[language].spellings);
    const twins = new Map();
    for (const word of spellings.keys()) if (/ß|ss/.test(word)) twins.set(swiss(word), word);
    loaded.set(language, { spellings, traps: readTable(FILES[language].traps), twins });
  }
  return loaded.get(language);
}

/**
 * What the list knows of `term`; forms take the term's initial case, commonest first.
 *
 * A word without a line of its own is looked up as its ss/ß twin, which is then a form too:
 * Strasse gives Straße and its spellings. Masse and Maße each have a line, so neither gives the other.
 *
 * @returns {{forms: {form: string, sure: boolean, ambiguous: boolean}[], traps: Set<string>}}
 *   `sure`: common enough, and rarely another word. `ambiguous`: often another word.
 *   `traps`: lower-case rule-made forms that mostly are another word.
 */
export function listedSpellings(term, language = 'de') {
  const { spellings, traps, twins } = load(language);
  const word = term.normalize('NFC');
  const lower = word.toLowerCase();
  const key = spellings.has(lower) ? lower : twins.get(swiss(lower)) ?? lower;
  const upper = word.charAt(0) !== lower.charAt(0);
  const cased = (form) => (upper ? form.charAt(0).toUpperCase() + form.slice(1) : form);
  const line = spellings.get(key);
  const forms = (line ? line.split('\t') : []).map((field) => {
    const [form, texts, pct] = field.split(':');
    const ambiguous = Number(pct) < SPELLING_LIST_SURE_PCT;
    return { form, sure: !ambiguous && Number(texts) >= SPELLING_LIST_SURE_TEXTS, ambiguous };
  });
  if (key !== lower) forms.unshift({ form: key, sure: true, ambiguous: false });
  return {
    forms: forms.filter((f) => f.form !== lower).map((f) => ({ ...f, form: cased(f.form) })),
    traps: new Set(traps.get(key)?.split('\t')),
  };
}
