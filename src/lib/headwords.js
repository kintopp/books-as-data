// Turns dictionary headwords into search forms, for sgbr_spelling_variants: cleans
// each one and tells a spelling of the term from another word its article mentions.

import { SPELLING_TERM_MIN_LEN, SPELLING_TERM_MAX_LEN } from '../config.js';

// Spelled out because the phonetic letters ʷ and ⁿ also match \p{L}.
const WORD = /^[a-zäöüß]+(?:[ '-][a-zäöüß]+)*$/i;
const MAX_CODE_POINT = 0x10FFFF;

/** A dictionary's raw lemma as a plain word or phrase, or null when it is not one. */
export function headword(raw) {
  const w = raw
    .replace(/<span\b[^>]*>.*?<\/span>/gi, '')
    .replace(/&#x([0-9a-f]+);/gi, (ref, hex) => {
      const code = parseInt(hex, 16);
      return code <= MAX_CODE_POINT ? String.fromCodePoint(code) : ref;
    })
    .replace(/&amp;/g, '&')
    .replace(/ʷ/g, 'w').replace(/ⁿ/g, 'n').replace(/=/g, '')
    // Drops accents and length marks, but keeps the umlauts of a, o and u.
    .normalize('NFD').replace(/(?<![aou])\u0308|[\u0300-\u0307\u0309-\u036f]/gi, '').normalize('NFC')
    // Brackets and stops, then a homonym number or a gender letter.
    .replace(/[()[\],.]/g, '').replace(/\s+(?:[IVX]+|[A-Z])$/, '').replace(/\s+/g, ' ').trim();
  return w.length >= SPELLING_TERM_MIN_LEN && w.length <= SPELLING_TERM_MAX_LEN && WORD.test(w) ? w : null;
}

const bare = (w) => w.toLowerCase().replace(/[ '-]/g, '');

// Folds regular period spelling, so that Meiß and Mais share a key.
const spellingKey = (w) => bare(w).replace(/ß/g, 'ss').replace(/th|dt/g, 't')
  .replace(/[ae][iy]|[eä]u/g, 'ei').replace(/y/g, 'i').replace(/ck/g, 'k').replace(/tz/g, 'z').replace(/c(?=[aoulr])/g, 'k')
  .replace(/ä/g, 'e').replace(/ue|ü/g, 'u').replace(/ö/g, 'o').replace(/ie/g, 'i').replace(/(.)\1+/g, '$1');

function levenshtein(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length];
}

const startsUpper = (w) => w[0] !== w[0].toLowerCase();

/**
 * Sorts the dictionaries' entries into spellings of `term` and other words.
 * Adelung and Campe answer with every headword whose article mentions the term, so
 * those pass a spelling-distance check. The Idiotikon answers with Swiss headwords
 * for the modern word, which can be spelled quite differently.
 * @param {string} term
 * @param {Record<'idiotikon'|'adelung'|'campe', {lemma: string, url: string|null}[]>} entries
 * @returns {{forms: {form: string, sources: string[], url: string|null}[], words: string[]}}
 */
export function selectDictionaryForms(term, { idiotikon, adelung, campe }) {
  const termLower = term.toLowerCase();
  const termBare = bare(term);
  const termKey = spellingKey(term);
  const maxDistance = Math.floor(termKey.length / 4);
  const near = new Map();
  const words = new Map();

  const add = (list, w, source, url, distance) => {
    const key = w.toLowerCase();
    const known = list.get(key);
    if (!known) list.set(key, { form: w, sources: [source], url, distance });
    else if (!known.sources.includes(source)) known.sources.push(source);
  };

  for (const [source, list] of [['adelung', adelung], ['campe', campe]]) {
    for (const { lemma, url } of list) {
      const w = headword(lemma);
      if (!w || w.toLowerCase() === termLower) continue;
      if (bare(w) !== termBare && bare(w).includes(termBare)) continue; // a compound or an inflection
      const key = spellingKey(w);
      const distance = levenshtein(key, termKey);
      // In a four-letter word, a replaced letter usually makes another word (Mais, Mein);
      // an added or dropped one can still be a spelling (Arzt, Aerzt).
      const limit = termKey.length === 4 && key.length === 4 ? 0 : maxDistance;
      add(distance <= limit ? near : words, w, source, url, distance);
    }
  }

  const forms = new Map([...near].sort(([, a], [, b]) => a.distance - b.distance));
  for (const { lemma, url } of idiotikon) {
    const w = headword(lemma);
    // Beside a capitalised noun, a lowercase headword is a verb. A lowercase term
    // proves nothing: it can be a noun typed that way.
    if (!w || w.toLowerCase() === termLower || (startsUpper(term) && !startsUpper(w))) continue;
    add(forms, w, 'idiotikon', url);
  }
  return {
    forms: [...forms.values()].map(({ form, sources, url }) => ({ form, sources, url })),
    words: [...words.values()].map((w) => w.form),
  };
}
