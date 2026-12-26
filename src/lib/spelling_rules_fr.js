// Rule-derived period spellings of a modern French word, for sgbr_spelling_variants.
// The groups mean what they mean for German: a `change` rule can yield another word
// (sûr -> sur), so a form it touches always needs a look at its passages.

import { SPELLING_MAX_RULE_FORMS } from '../config.js';

const V = 'aeiouyàâéèêëîïôöûüœ';
const PLAIN = { â: 'a', ê: 'e', î: 'i', ô: 'o', û: 'u' };

const rule = (id, group, re, to) => Object.freeze({ id, group, re, to });

// In order of priority under the cap.
const RULES = Object.freeze([
  rule('grave_none', 'respell', /è/g, 'e'),
  rule('nts_ns', 'respell', /(?<=[ae])nts$/, 'ns'),
  rule('lig_oe', 'respell', /œ/g, 'oe'),
  // For a term typed oeuvre, coeur, foetus; not poete or moelle, which never had the ligature.
  rule('oe_lig', 'respell', /^oe|oe(?=u)|(?<=^f)oe(?=t)/g, 'œ'),
  rule('mps_ms', 'respell', /mps$/, 'ms'),
  rule('acute_none_first', 'respell', /^é/, 'e'),
  // The final é stays: without it, marché would become the verb marche.
  rule('acute_none_nonfinal', 'respell', /é(?!e?s?$)/g, 'e'),
  rule('grave_acute', 'respell', /è/g, 'é'),
  // Not naissance: noissance is half of a con-noissance cut at the line end.
  rule('ai_oi_stem', 'respell', /(?<!^n)(?:ai(?=bl|ss)|aî(?=t))/g, (m) => `o${m[1]}`),
  rule('oi_oix', 'respell', /(?<=[ou])([iu])$/, '$1x'),
  rule('trema_poe', 'respell', /oè/g, 'oë'),
  rule('ii_y', 'respell', /ï/g, 'y'),
  rule('z_s', 'respell', new RegExp(`(?<=[${V}])z(?=[${V}])`, 'g'), 's'),
  rule('nds_ns', 'respell', /(?<=[ae])nds$/, 'ns'),
  rule('trema_ou', 'respell', /ou(?=[aeiéè])/g, 'oü'),
  rule('circ_none', 'change', /[âêîôû]/g, (c) => PLAIN[c]),
  rule('undouble', 'change', /([lntpfrm])\1/g, '$1'),
  rule('ais_ois', 'change', /ais(?=e?s?$)/, 'ois'),
]);

// One rule, then a second one in any order: unlike the German table, some of these only
// apply to what another has made.
function respell(word) {
  const seen = new Map();
  let layer = [{ form: word, rules: [] }];
  for (let depth = 0; depth < 2; depth++) {
    const next = [];
    for (const from of layer) {
      for (const r of RULES) {
        if (from.rules.includes(r.id)) continue;
        const form = from.form.replace(r.re, r.to);
        if (form === from.form || form === word) continue;
        const rules = [...from.rules, r.id];
        const group = rules.some((id) => RULES.find((x) => x.id === id).group === 'change') ? 'change' : 'respell';
        const known = seen.get(form);
        if (!known) {
          const made = { form, rules, group };
          seen.set(form, made);
          next.push(made);
        } else if (known.group === 'change' && group === 'respell') Object.assign(known, { rules, group });
      }
    }
    layer = next;
  }
  return [...seen.values()];
}

const IRREGULAR_PLURALS = new Map(Object.entries({
  œil: ['yeux'], ciel: ['cieux'], aïeul: ['aïeux', 'aïeuls'],
  bail: ['baux'], corail: ['coraux'], émail: ['émaux'], soupirail: ['soupiraux'], travail: ['travaux'], vantail: ['vantaux'], vitrail: ['vitraux'],
  bijou: ['bijoux'], caillou: ['cailloux'], chou: ['choux'], genou: ['genoux'], hibou: ['hiboux'], joujou: ['joujoux'], pou: ['poux'],
  bleu: ['bleus'], pneu: ['pneus'], landau: ['landaus'],
}));

/** The plurals of a French noun or adjective; none for a word that already ends like one. */
export function frenchPlurals(term) {
  const word = term.normalize('NFC');
  if (!/\p{L}$/u.test(word) || /[sxz]$/i.test(word)) return [];
  const irregular = IRREGULAR_PLURALS.get(word.toLowerCase());
  if (irregular) return irregular;
  if (/al$/i.test(word)) return [`${word.slice(0, -1)}ux`, `${word}s`];
  return [/(?:eau|eu|au)$/i.test(word) ? `${word}x` : `${word}s`];
}

/** Whether l' and d' can stand before a word; an h that forbids it (hasard) is not told apart, and costs nothing. */
export const canElide = (word) => new RegExp(`^[h${V}æ]`, 'i').test(word);

/** The forms with an elided article or preposition, which full text keeps as one word. A plural takes d' only. */
export const elidedForms = (forms, term) => forms.filter(canElide)
  .flatMap((f) => (/[sxz]$/i.test(f) && !/[sxz]$/i.test(term) ? [`d'${f}`] : [`l'${f}`, `d'${f}`]));

/**
 * Spellings of `term` and of its plural, in rule-table order; the plural itself and every
 * form made from it carry the rule id `plural`.
 * @returns {{forms: {form: string, rules: string[], group: 'respell'|'change'}[], overflow: object[]}}
 *   the shape of ruleForms in spelling_rules.js; the cap holds for each of singular and plural.
 */
export function frenchRuleForms(term, { cap = SPELLING_MAX_RULE_FORMS } = {}) {
  const word = term.normalize('NFC');
  const lower = word.toLowerCase();
  const upper = word.charAt(0) !== lower.charAt(0);
  const forms = new Map();
  const overflow = new Map();
  const add = (list) => list.forEach((f, i) => {
    if (f.form !== lower && !forms.has(f.form) && !overflow.has(f.form)) (i < cap ? forms : overflow).set(f.form, f);
  });
  add(respell(lower));
  for (const plural of frenchPlurals(lower)) {
    // Few words in -al take -als (bals): chevals may not be used unread.
    const doubtful = plural.endsWith('als');
    add([{ form: plural, rules: ['plural'], group: doubtful ? 'change' : 'respell' }]);
    add(respell(plural).map((f) => ({ ...f, rules: ['plural', ...f.rules], group: doubtful ? 'change' : f.group })));
  }
  const cased = (f) => (upper ? { ...f, form: f.form.charAt(0).toUpperCase() + f.form.slice(1) } : f);
  return { forms: [...forms.values()].map(cased), overflow: [...overflow.values()].map(cased) };
}
