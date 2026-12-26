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
  rule('nis_nisz', 'respell', /nis$/g, 'niß'),
  rule('nis_nusz', 'respell', /nis$/g, 'nuß'),
  rule('ss_sz', 'respell', /ss/g, 'ß'),
  rule('uuml_ue', 'respell', /ü/g, 'ue'),
  rule('insert_e', 'respell', new RegExp(`(?<=[${C}])(?=n(?:ei|ey)$)`, 'g'), 'e'),
  rule('ei_eu', 'change', /ei/g, 'eu'),
  rule('ae_e', 'change', /ä/g, 'e'),
  rule('s_ss', 'change', new RegExp(`(?<=[${V}])s(?=[${V}]|$)`, 'g'), 'ss'),
]);

const apply = (r, word) => word.replace(r.re, r.to);

/**
 * One- and two-rule spellings of `term`, in rule-table order.
 * @returns {{forms: {form: string, rules: string[], group: 'respell'|'change'}[], overflow: object[]}}
 *   `forms` holds the first `cap`; the rest is `overflow`.
 */
export function ruleForms(term, { cap = SPELLING_MAX_RULE_FORMS } = {}) {
  const lower = term.normalize('NFC').toLowerCase();
  const seen = new Set([lower]);
  const all = [];
  const add = (form, rules) => {
    if (seen.has(form)) return;
    seen.add(form);
    all.push({ form, rules, group: rules.some((id) => RULES.find((r) => r.id === id).group === 'change') ? 'change' : 'respell' });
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
  const upper = term.charAt(0) !== term.charAt(0).toLowerCase();
  const out = all.map((f) => (upper ? { ...f, form: f.form.charAt(0).toUpperCase() + f.form.slice(1) } : f));
  return { forms: out.slice(0, cap), overflow: out.slice(cap) };
}
