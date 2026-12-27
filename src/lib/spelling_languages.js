// What sgbr_spelling_variants does differently per language of the word: how the language is
// called in the facet, whether the outside dictionaries cover it, and where its forms come from.

import { germanLongS, ruleForms, tzAsSz } from './spelling_rules.js';
import { elidedForms, frenchRuleForms } from './spelling_rules_fr.js';
import { englishSpellings } from './spelling_rules_en.js';
import { italianElided, italianSpellings } from './spelling_rules_it.js';
import { italianFacts, latinHeadwords, latinSpellings, listedSpellings, longSKept, longSMisread, withLigatures } from './spelling_list.js';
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
// Each `suggest` takes the term, the first year counted, the used forms and whether full text is searched, and returns { suggestions, traps, listed, headwords }: `listed` says whether a word list has the term,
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

const changed = (forms, change) => [...new Set(forms.map(change).filter((f, i) => f !== forms[i]))];

// The searched forms and those that need no look at their passages. A misreading is no form that the page can have.
function printedForms(word, used, { suggestions, traps }) {
  const doubted = new Set(suggestions.filter((s) => s.listed?.ambiguous).flatMap((s) => s.forms));
  const isSure = (s) => s.listed?.sure || (s.group === 'respell' && !s.pastCap
    && !s.forms.some((f) => doubted.has(f) || traps.has(f.toLowerCase())));
  return [word, ...used, ...suggestions.filter((s) => isSure(s) && !s.rules.some((r) => r.startsWith('ocr_'))).flatMap((s) => s.forms)];
}

// With the ſ that the OCR kept, all as one entry. ſ makes no other word, so it needs no look either.
function withLongS(printed, found, change) {
  const forms = changed(printed, change);
  const kept = { forms, origin: ['rule'], rules: ['long_s'], group: 'respell', listed: null, pastCap: false };
  return forms.length ? { ...found, suggestions: [...found.suggestions, kept] } : found;
}

function german(term, _yearFrom, used) {
  const list = listedSpellings(term);
  const misread = changed([term], tzAsSz);
  const found = {
    suggestions: [...ofRules(ruleForms(term)), ...ofList(list), ...ofOcr([...misread, ...changed(misread, germanLongS)], 'ocr_tz')],
    traps: list.traps, listed: list.forms.length > 0, headwords: [],
  };
  // At any date: Fraktur kept the long s to the end.
  return withLongS(printedForms(term, used.filter((f) => !misread.includes(f)), found), found, germanLongS);
}

// Wikisource has the old plurals under the modern plural only, so that is looked up too. When
// that plural is mostly another word (mais for mai), so are its spellings.
function french(term, yearFrom, used, fullText) {
  const ruled = frenchRuleForms(term);
  const plurals = ruled.forms.filter((f) => f.rules.join() === 'plural');
  const list = listedSpellings(term, 'fr');
  const ofPlural = ({ form }) => {
    const entries = ofList(listedSpellings(form, 'fr'), ['plural']);
    return list.traps.has(form.toLowerCase()) ? entries.map((e) => ({ ...e, listed: { sure: false, ambiguous: true } })) : entries;
  };
  const old = [...ofList(list), ...plurals.flatMap(ofPlural)];
  const found = { suggestions: [...ofRules(ruled), ...old], traps: list.traps, listed: old.length > 0, headwords: [] };
  const printed = printedForms(term, used.filter((f) => !f.includes("'")), found);
  const hasLongS = yearFrom < SPELLING_LONG_S_BEFORE;
  const misread = hasLongS ? ofOcr(longSMisread(printed, 'fr'), 'ocr_long_s') : [];
  const read = { ...found, suggestions: [...found.suggestions, ...misread] };
  const all = hasLongS ? withLongS(printed, read, longSKept) : read;
  if (!fullText) return all;
  // Last, so that every reading of the word is in it: l'histoire, l'hiftoire, l'hiſtoire.
  const readings = [...printed, ...misread.filter((s) => s.group === 'respell').flatMap((s) => s.forms), ...(hasLongS ? changed(printed, longSKept) : [])];
  const forms = [...new Set(elidedForms(readings, term))];
  const elided = { forms, origin: ['rule'], rules: ['elided'], group: 'respell', listed: null, pastCap: false };
  return forms.length ? { ...all, suggestions: [...all.suggestions, elided] } : all;
}

const ligated = (forms) => changed(forms, withLigatures);

// What the printed page and its OCR make of the sure forms, one entry each for the whole word, so that
// they cost one count. Books of before 1800 mostly have both at once (quæftio), so the f-forms come
// with the ligature too.
function latinPrint(spellings, yearFrom) {
  const sure = spellings.filter((s) => s.sure).flatMap((s) => s.forms);
  const ligatures = ligated(sure);
  const longS = yearFrom >= SPELLING_LONG_S_BEFORE ? [] : longSMisread(sure, 'la');
  return [
    ...(ligatures.length ? [{ forms: ligatures, origin: ['rule'], rules: ['ligature'], group: 'respell', listed: null, pastCap: false }] : []),
    ...ofOcr([...longS, ...ligated(longS)], 'ocr_long_s'),
  ];
}

// One entry per spelling, its endings with it: counted one by one they would be about twenty
// requests for a word.
// An ending is looked up under its dictionary form, unless it can be of several. A term with a line of
// its own is looked up as it is.
function latin(term, yearFrom, used) {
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
  const found = { suggestions: [...suggestions, ...latinPrint(spellings, yearFrom)], traps: new Set(), listed: suggestions.length > 0, headwords };
  return yearFrom >= SPELLING_LONG_S_BEFORE || !found.listed ? found : withLongS(printedForms(term, used, found), found, longSKept);
}

// One entry per rule, or per spelling of the list, with all its endings, as for Latin. The list has no counts, so its
// forms always need a look. A plural that another noun has too (parti: parto,
// parte) is an entry of its own, to be checked; a changed form that is one is left out.
function italian(term, yearFrom, used, fullText) {
  const lower = term.toLowerCase();
  const cased = (f) => (term.charAt(0) === lower.charAt(0) ? f : f.charAt(0).toUpperCase() + f.slice(1));
  const { plurals, traps, spellings } = italianFacts(lower);
  const entry = (forms, rules, group = 'respell') => ({ forms: forms.map(cased), origin: ['rule'], rules, group, listed: null, pastCap: false });
  const suggestions = italianSpellings(lower, plurals ?? undefined).flatMap(({ forms, rules, group }) => [
    entry(forms.filter((f) => !traps.has(f)), rules, group),
    ...(group === 'change' ? [] : forms.filter((f) => traps.has(f)).map((f) => entry([f], rules))),
  ]).filter((s) => s.forms.length);
  suggestions.push(...spellings.map((forms) => ({ forms: forms.map(cased), origin: ['liita'], rules: [], group: null, listed: { sure: false, ambiguous: false } })));
  const found = { suggestions, traps, listed: spellings.length > 0, headwords: [] };
  const printed = printedForms(term, used.filter((f) => !f.includes("'")), found);
  const hasLongS = yearFrom < SPELLING_LONG_S_BEFORE;
  const misread = hasLongS ? longSMisread(printed, 'it') : [];
  const read = { ...found, suggestions: [...suggestions, ...ofOcr(misread, 'ocr_long_s')] };
  const all = hasLongS ? withLongS(printed, read, longSKept) : read;
  if (!fullText) return all;
  // The plain spelling first: where the query has no room for all, the readings of a long s go.
  const readings = [italianElided(printed, term), ...(hasLongS ? [
    italianElided([...printed.filter((f) => longSKept(f) === f), ...misread.filter((f) => f.length >= SPELLING_OCR_SURE_LETTERS)], term, 'f'),
    italianElided(printed.map(longSKept), term, 'ſ'),
  ] : [])];
  // Two entries: French has l' and d' too, so only the prepositions are surely Italian.
  const elided = ['articles', 'prepositions'].map((k) => [...new Set(readings.flatMap((r) => r[k]))])
    .filter((forms) => forms.length).map((forms) => ({ forms, origin: ['rule'], rules: ['elided'], group: 'respell', listed: null, pastCap: false }));
  return { ...all, suggestions: [...all.suggestions, ...elided] };
}

// One entry per rule, with all the endings. The rules hold closed lists, so no form needs a trap table.
function english(term, yearFrom, used) {
  const lower = term.toLowerCase();
  const cased = (f) => (term.charAt(0) === lower.charAt(0) ? f : f.charAt(0).toUpperCase() + f.slice(1));
  const suggestions = englishSpellings(lower).map(({ forms, rules, group }) => (
    { forms: forms.map(cased), origin: ['rule'], rules, group, listed: null, pastCap: false }));
  const found = { suggestions, traps: new Set(), listed: false, headwords: [] };
  if (yearFrom >= SPELLING_LONG_S_BEFORE) return found;
  const printed = printedForms(term, used, found);
  const read = { ...found, suggestions: [...suggestions, ...ofOcr(longSMisread(printed, 'en'), 'ocr_long_s')] };
  return withLongS(printed, read, longSKept);
}

// `article` finds a term given with its article; `elided` names the articles in a report.
// `elisionIsProof`: a form with its article shows the language by itself. `trustsFilter`: where the caller's
// language filter holds this language only, a form is kept whatever its share is without the filter. For a language with
// few books the share would hold back much that is right; for the others it finds more wrong forms than it costs.
export const SPELLING_LANGUAGES = Object.freeze({
  de: Object.freeze({ name: 'German', facet: /deutsch/i, dictionaries: true, suggest: german }),
  fr: Object.freeze({ name: 'French', facet: /französisch/i, dictionaries: false, suggest: french, article: /^[ld]'(.+)$/i, elided: "l' or d'", elisionIsProof: true }),
  la: Object.freeze({ name: 'Latin', facet: /latein/i, dictionaries: false, suggest: latin }),
  it: Object.freeze({
    name: 'Italian', facet: /^italienisch$/i, dictionaries: false, suggest: italian, trustsFilter: true,
    article: /^(?:[ld]|un|gl|(?:de|a|da|ne|su)(?:ll|gl))'(.+)$/i, elided: "l', d', dell' and the like",
  }),
  en: Object.freeze({ name: 'English', facet: /^englisch$/i, dictionaries: false, suggest: english, trustsFilter: true }),
});
