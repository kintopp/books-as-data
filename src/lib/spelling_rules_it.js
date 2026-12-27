// Rule-derived period spellings of a modern Italian word, for sgbr_spelling_variants. The groups mean
// what they mean for German: a `change` rule can yield another word, so its forms need a look.

const V = 'aeiouàèéìòù';

/** The plurals that the ending of a noun or masculine adjective suggests; none for a word that has no other (città). */
export function regularPlurals(word) {
  const w = word.toLowerCase();
  const stem = w.slice(0, -1);
  if (/ista$/.test(w)) return [`${stem}i`];
  // Both were printed: provincie, province.
  if (/[cg]ia$/.test(w)) return [`${w.slice(0, -2)}e`, `${stem}e`];
  if (/[cg]a$/.test(w)) return [`${stem}he`];
  if (/a$/.test(w)) return [`${stem}e`];
  if (/ico$/.test(w)) return [`${stem}i`];
  if (/[cg]o$/.test(w)) return [`${stem}hi`];
  if (/io$/.test(w)) return [stem];
  return /[oe]$/.test(w) ? [`${stem}i`] : [];
}

const withJ = (w) => w.replace(new RegExp(`^i(?=[${V}])|(?<=[${V}])(?<![qg]u)i(?=[${V}])`, 'g'), 'j');

// Two spellings of one word that no rule makes.
const SAME_WORD = new Map([['storia', 'istoria'], ['istoria', 'storia'], ['uguale', 'eguale'], ['eguale', 'uguale']]);

const CHANGES = Object.freeze([
  ['cio_zio', (w) => w.replace(/c(?=(?:io|ii?|j)$)/, 'z'), /cio$/],
  ['zio_cio', (w) => w.replace(/z(?=(?:io|ii?|j)$)/, 'c'), /zio$/],
  ['uffi_offi', (w) => w.replace(/^uffi/, 'offi'), /^uffi/],
  ['zi_ti', (w) => w.replace(new RegExp(`(?<!z)zi(?=[${V}])`, 'g'), 'ti')],
  ['zi_zzi', (w) => w.replace(/(?<=[aeiou])zi(?=on[ei]$)/, 'zzi'), /[aeiou]zione$/],
  ['cqu_qu', (w) => w.replace(/cqu/g, 'qu'), /cqu/],
  ['colt_cult', (w) => w.replace(/coltur(?=[ae]$)/, 'cultur'), /coltura$/],
  ['undouble', (w) => w.replace(/([bcdfglmnprstvz])\1/g, '$1')],
  ['uo_o', (w) => w.replace(/uo/g, 'o')],
  ['aio_aro', (w) => w.replace(/a[ij]o$/, 'aro').replace(/a[ij]$/, 'ari'), /aio$/],
  ['ist_inst', (w) => w.replace(/^ist/, 'inst'), /^ist[aiu]|^istr/],
]);

/**
 * Spellings of a lower-case `word` and its `plurals`, one entry per rule with all the endings.
 * @returns {{forms: string[], rules: string[], group: 'respell'|'change'}[]}
 */
export function italianSpellings(word, plurals = regularPlurals(word)) {
  const base = [word, ...plurals];
  const seen = new Set([word]);
  const entries = [];
  const add = (rule, forms, group = 'respell') => {
    const fresh = [...new Set(forms)].filter((f) => !seen.has(f));
    fresh.forEach((f) => seen.add(f));
    if (fresh.length) entries.push({ forms: fresh, rules: [rule], group });
  };
  add('plural', plurals);
  const stem = /.{3}io$/.test(word) ? word.slice(0, -2) : null;
  add('i_j', [...base.map(withJ), ...(stem ? [`${stem}j`] : [])]);
  // An entry of its own: studii, officii are Latin too.
  if (stem && !new RegExp(`[${V}]$`).test(stem)) add('io_ii', [`${stem}ii`]);
  const same = SAME_WORD.get(word);
  if (same) add('same_word', [same, ...regularPlurals(same)]);
  const respelled = entries.flatMap((e) => e.forms);
  for (const [rule, change, only] of CHANGES) {
    if (only && !only.test(word)) continue;
    // Two changes at once: offizio, ufizio.
    const from = rule === 'uffi_offi' || (rule === 'undouble' && /^uffi/.test(word)) ? [...seen] : [word, ...respelled];
    add(rule, from.map(change), 'change');
  }
  return entries;
}

export const canElideItalian = (word) => /^[aeiouàèéìòù]/i.test(word);
const SULL = { s: "sull'", f: "full'", ſ: "ſull'" };

/**
 * The forms with an elided article, and those with an elided preposition, which full text keeps as one word.
 * A plural takes d' only. `s` is how the reading has its long s, which sull' shares.
 */
export function italianElided(forms, term, s = 's') {
  const last = (w) => w.at(-1).toLowerCase();
  const words = forms.filter(canElideItalian);
  const singular = words.filter((w) => last(w) === last(term));
  const un = (w) => (last(w) === 'o' ? [] : [`un'${w}`]);
  return {
    articles: words.flatMap((w) => (singular.includes(w) ? [`l'${w}`, `d'${w}`, ...un(w)] : [`d'${w}`])),
    prepositions: singular.flatMap((w) => ["dell'", "all'", "dall'", "nell'", SULL[s]].map((p) => p + w)),
  };
}
