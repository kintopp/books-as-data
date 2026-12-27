// The golden table is the spec for the English spelling rules: never regenerate it from the code.
// The old forms are from texts of 1700-1900.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { englishPlurals, englishSpellings } from '../src/lib/spelling_rules_en.js';
import { longSMisread } from '../src/lib/spelling_list.js';
import { SPELLING_LANGUAGES } from '../src/lib/spelling_languages.js';

const of = (word, group) => englishSpellings(word).filter((e) => e.group === group).flatMap((e) => e.forms);

const GOLDEN = [
  ['colour', ['colours', 'color', 'colors'], []],
  ['color', ['colour', 'colours'], []],
  ['honourable', ['honorable'], []],
  ['governor', ['governour'], []],
  ['civilisation', ['civilization'], []],
  ['organized', ['organised'], []],
  ['surprise', ['surprize'], []],
  ['centre', ['center'], []],
  ['connection', ['connexion', 'connexions'], []],
  ['expense', ['expence', 'expences'], []],
  ['judgment', ['judgement'], []],
  ['traveler', ['traveller'], []],
  ['skilful', ['skillful'], []],
  ['fullness', ['fulness'], []],
  ['enclosure', ['inclosure'], []],
  ['inquiry', ['enquiry', 'enquiries'], []],
  ['movable', ['moveable'], []],
  ['public', ['publick'], []],
  ['aesthetic', ['æsthetic', 'esthetic'], []],
  ['haemorrhage', ['hemorrhage', 'hæmorrhage'], []],
  ['foetus', ['fetus', 'fœtus'], []],
  ['ancient', ['antient'], []],
  ['clothes', ['cloaths'], []],
  ['complete', ['compleat'], []],
  ['encyclopaedia', ['encyclopædia', 'encyclopedia'], []],
  ['dialogue', ['dialog'], []],
  ['show', ['shew', 'shews'], []],
  ['monkey', ['monkeys', 'monkies'], []],
  ['satire', [], ['satyr', 'satyrs']],
  ['tailor', [], ['taylor']],
  ['money', [], ['mony']],
  ['sense', [], ['sence']],
  ['genius', [], ['genious']],
];

for (const [term, respelled, changed] of GOLDEN) {
  test(`englishSpellings(${term}) has the printed forms, those that could be another word apart`, () => {
    for (const f of respelled) assert.ok(of(term, 'respell').includes(f), f);
    assert.deepEqual(changed.filter((f) => !of(term, 'change').includes(f) || of(term, 'respell').includes(f)), []);
  });
}

test('no rule makes another word', () => {
  for (const [w, f] of [
    ['four', 'for'], ['prize', 'prise'], ['meter', 'metre'], ['laboratory', 'labouratory'], ['honorary', 'honourary'],
    ['analyses', 'analyzes'], ['bloc', 'block'], ['size', 'sise'], ['wise', 'wize'], ['hemisphere', 'haemisphere'],
  ]) assert.ok(!of(w, 'respell').includes(f), `${w}, ${f}`);
  for (const w of ['shoes', 'heroes', 'poem', 'poet', 'does']) assert.ok(!englishSpellings(w).some((e) => e.rules[0] === 'ligature'), w);
});

test('plurals follow the endings', () => {
  for (const [w, expected] of [
    ['city', ['cities']], ['church', ['churches']], ['monarch', ['monarchs']], ['basis', ['bases']], ['woman', ['women']], ['nobleman', ['noblemen']], ['Roman', ['romans']], ['dragoman', ['dragomans']],
    ['German', ['germans']], ['day', ['days']], ['hero', ['heros', 'heroes']], ['organised', []], ['hundred', ['hundreds']], ['colours', []], ['prey', ['preys']],
  ]) assert.deepEqual(englishPlurals(w), expected, w);
});

test('a long s read as f is a form unless it is an English word, and only before 1850', () => {
  assert.deepEqual(longSMisread(['history', 'same', 'sound', 'possession', 'house', 'wises'], 'en'), ['hiftory', 'poffeffion', 'houfe']);
  const forms = (year) => SPELLING_LANGUAGES.en.suggest('History', year, [], true).suggestions.flatMap((s) => s.forms);
  assert.ok(forms(1700).includes('Hiftory') && forms(1700).includes('Hiſtory'));
  assert.ok(!forms(1850).some((f) => /[ſf]/.test(f)));
});
