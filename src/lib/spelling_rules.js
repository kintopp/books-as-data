// Rule-derived period spellings of a modern German word, for sgbr_spelling_variants.
// `respell` rules only respell; `change` rules can yield another German word
// (Heirat -> Heurat), so a form they touch always needs a look at its passages.

import { SPELLING_MAX_RULE_FORMS } from '../config.js';

const V = 'aeiouäöüy';
const C = 'bcdfghjklmnpqrstvwxzß';

const rule = (id, group, re, to) => Object.freeze({ id, group, re, to });

export const RULES = Object.freeze([
  // Not global: a word with t at both ends takes th at the first only (That, not Thath).
  rule('t_th', 'respell', new RegExp(`^t(?=[${V}])|(?<=[${V}])t$`), 'th'),
  rule('ei_ey', 'respell', /ei/g, 'ey'),
  rule('ai_ay', 'respell', /ai/g, 'ay'),
  rule('k_c', 'respell', /^k(?=[aoulr])/g, 'c'),
  rule('k_ck', 'respell', new RegExp(`(?<=[${V}])k(?=[${V}lr])`, 'g'), 'ck'),
  rule('z_tz', 'respell', new RegExp(`(?<=[${V}lnr])z`, 'g'), 'tz'),
  // One rule, since a printer who set Stük also set Saz: two would add mixed forms (Grundstücksaz).
  // The vowel before it leaves Nachtzeit alone.
  rule('ck_k_tz_z', 'respell', new RegExp(`(?<=[${V}])(?:c(?=k)|t(?=z))`, 'g'), ''),
  rule('nis_nisz', 'respell', /nis$/g, 'niß'),
  // Between the two -nis rules, so that it gives Zeugniss but not Zeugnuss.
  rule('sz_ss', 'respell', /ß/g, 'ss'),
  rule('nis_nusz', 'respell', /nis$/g, 'nuß'),
  rule('ss_sz', 'respell', new RegExp(`ss(?![${V}])`, 'g'), 'ß'),
  rule('uuml_ue', 'respell', /ü/g, 'ue'),
  rule('insert_e', 'respell', new RegExp(`(?<=[${C}])(?=n(?:ei|ey)$)`, 'g'), 'e'),
  rule('ei_eu', 'change', /ei/g, 'eu'),
  rule('ae_e', 'change', /ä/g, 'e'),
  // Masse and Maße are two words, Strasse and Straße are one: the word list tells them apart.
  rule('ss_sz_mid', 'change', new RegExp(`ss(?=[${V}])`, 'g'), 'ß'),
  rule('s_ss', 'change', new RegExp(`(?<=[${V}])s(?=[${V}]|$)`, 'g'), 'ss'),
]);

/**
 * A lower-case word as the OCR mostly gives its Fraktur tz: Geseß for Gesetz. No spelling, so it is
 * not in RULES and never combines with them.
 */
export const tzAsSz = (word) => word.replaceAll('tz', 'ß');

/**
 * A German word with the long s of Fraktur, where the OCR kept it: Verfaſſung. An s that ends a part of
 * the word is round (Geſchichtsbuch, Ausſicht); the letter after it mostly tells.
 */
export const germanLongS = (word) => word.replace(/(?<=[Aa]u)ss(?!e[nr])|ss(?=[cpt])/g, 'sſ').replace(/s(?=[aeiouäöüycpst])/g, 'ſ');

const apply = (r, word) => word.replace(r.re, r.to);

/**
 * One- and two-rule spellings of `term`, in rule-table order.
 * @returns {{forms: {form: string, rules: string[], group: 'respell'|'change'}[], overflow: object[]}}
 *   `forms` holds the first `cap`; the rest is `overflow`.
 */
export function ruleForms(term, { cap = SPELLING_MAX_RULE_FORMS } = {}) {
  const lower = term.normalize('NFC').toLowerCase();
  const seen = new Map();
  // A form that a respelling reaches is one, even if a rule that can change the word came first.
  const add = (form, rules) => {
    if (form === lower) return;
    const group = rules.some((id) => RULES.find((r) => r.id === id).group === 'change') ? 'change' : 'respell';
    const known = seen.get(form);
    if (!known) seen.set(form, { form, rules, group });
    else if (known.group === 'change' && group === 'respell') Object.assign(known, { rules, group });
  };
  for (const r of RULES) add(apply(r, lower), [r.id]);
  for (let i = 0; i < RULES.length; i++) {
    const a = apply(RULES[i], lower);
    if (a === lower) continue;
    for (let j = i + 1; j < RULES.length; j++) {
      const b = apply(RULES[j], a);
      if (b !== a) add(b, [RULES[i].id, RULES[j].id]);
    }
  }
  const all = [...seen.values()];
  const upper = term.charAt(0) !== term.charAt(0).toLowerCase();
  const out = all.map((f) => (upper ? { ...f, form: f.form.charAt(0).toUpperCase() + f.form.slice(1) } : f));
  return { forms: out.slice(0, cap), overflow: out.slice(cap) };
}
