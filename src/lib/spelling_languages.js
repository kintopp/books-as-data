// What sgbr_spelling_variants does differently per language of the word: how the language is
// called in the facet, whether the outside dictionaries cover it, and where its forms come from.

import { ruleForms, tzAsSz } from './spelling_rules.js';
import { frenchRuleForms } from './spelling_rules_fr.js';
import { latinHeadwords, latinLongSForms, latinSpellings, listedSpellings, withLigatures } from './spelling_list.js';
import { SPELLING_LONG_S_BEFORE, SPELLING_MAX_RULE_FORMS, SPELLING_OCR_SURE_LETTERS } from '../config.js';

/**
 * @typedef {object} Suggestion
 * @property {string[]} forms  counted and searched together; the first one names the entry
 * @property {string[]} origin
 * @property {string[]} rules
 * @property {'respell'|'change'|null} group  of its rules; null when no rule made it
 * @property {{sure: boolean, ambiguous: boolean}|null} listed  null when no word list has it
 * @property {boolean} [pastCap]
 */
// Each `suggest` takes the term and the first year counted, and returns { suggestions, traps, listed, headwords }: `listed` says whether a word list has the term,
// `headwords` names the dictionary forms of a term that is an ending of theirs: the one it was looked up
// under, or all it can be, itself first if it is one.

const ofRules = ({ forms, overflow }) => [
  ...forms.map((f) => ({ ...f, pastCap: false })), ...overflow.map((f) => ({ ...f, pastCap: true })),
].map(({ form, rules, group, pastCap }) => ({ forms: [form], origin: ['rule'], rules, group, listed: null, pastCap }));

const ofList = ({ forms }, rules = []) => forms.map(({ form, origin, sure, ambiguous }) => (
  { forms: [form], origin: [origin], rules, group: null, listed: { sure, ambiguous } }));

const ofOcr = (forms, rule) => [
  [forms.filter((f) => f.length >= SPELLING_OCR_SURE_LETTERS), 'respell'], [forms.filter((f) => f.length < SPELLING_OCR_SURE_LETTERS), 'change'],
].filter(([group]) => group.length)
  .map(([group, kind]) => ({ forms: group, origin: ['rule'], rules: [rule], group: kind, listed: null, pastCap: false }));

function german(term) {
  const list = listedSpellings(term);
  const misread = [tzAsSz(term)].filter((form) => form !== term);
  return { suggestions: [...ofRules(ruleForms(term)), ...ofList(list), ...ofOcr(misread, 'ocr_tz')], traps: list.traps, listed: list.forms.length > 0, headwords: [] };
}

// Wikisource has the old plurals under the modern plural only, so that is looked up too. When
// that plural is mostly another word (mais for mai), so are its spellings.
function french(term) {
  const ruled = frenchRuleForms(term);
  const plurals = ruled.forms.filter((f) => f.rules.join() === 'plural');
  const list = listedSpellings(term, 'fr');
  const ofPlural = ({ form }) => {
    const entries = ofList(listedSpellings(form, 'fr'), ['plural']);
    return list.traps.has(form.toLowerCase()) ? entries.map((e) => ({ ...e, listed: { sure: false, ambiguous: true } })) : entries;
  };
  const old = [...ofList(list), ...plurals.flatMap(ofPlural)];
  return { suggestions: [...ofRules(ruled), ...old], traps: list.traps, listed: old.length > 0, headwords: [] };
}

const ligated = (forms) => forms.map(withLigatures).filter((f, i) => f !== forms[i]);

// What the printed page and its OCR make of the sure forms, one entry each for the whole word, so that
// they cost one count. Books of before 1800 mostly have both at once (quæftio), so the f-forms come
// with the ligature too.
function latinPrint(spellings, yearFrom) {
  const sure = spellings.filter((s) => s.sure).flatMap((s) => s.forms);
  const ligatures = ligated(sure);
  const longS = yearFrom >= SPELLING_LONG_S_BEFORE ? [] : latinLongSForms(sure);
  return [
    ...(ligatures.length ? [{ forms: ligatures, origin: ['rule'], rules: ['ligature'], group: 'respell', listed: null, pastCap: false }] : []),
    ...ofOcr([...longS, ...ligated(longS)], 'ocr_long_s'),
  ];
}

// One entry per spelling, its endings with it: counted one by one they would be about twenty
// requests for a word.
// An ending is looked up under its dictionary form, unless it can be of several. A term with a line of
// its own is looked up as it is.
function latin(term, yearFrom) {
  const others = latinHeadwords(term);
  const own = latinSpellings(term);
  const headwords = own.length && others.length ? [term, ...others] : others;
  const spellings = !own.length && others.length === 1 ? latinSpellings(others[0]) : own;
  const suggestions = spellings.map(({ forms, kind, sure }, i) => ({
    forms,
    origin: [kind === 'rule' ? 'rule' : 'latin'],
    rules: { own: ['endings'], rule: ['one_letter'] }[kind] ?? [],
    group: kind === 'rule' ? 'change' : null,
    listed: kind === 'rule' ? null : { sure, ambiguous: false },
    pastCap: i >= SPELLING_MAX_RULE_FORMS,
  }));
  return { suggestions: [...suggestions, ...latinPrint(spellings, yearFrom)], traps: new Set(), listed: suggestions.length > 0, headwords };
}

export const SPELLING_LANGUAGES = Object.freeze({
  de: Object.freeze({ name: 'German', facet: /deutsch/i, dictionaries: true, suggest: german }),
  fr: Object.freeze({ name: 'French', facet: /französisch/i, dictionaries: false, suggest: french }),
  la: Object.freeze({ name: 'Latin', facet: /latein/i, dictionaries: false, suggest: latin }),
});
