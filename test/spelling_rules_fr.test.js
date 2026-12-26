// The golden table is the spec for the French spelling rules: never regenerate it from the code.
// It holds the forms that the rules gave when they were scored on texts of 1704-1797.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frenchPlurals, frenchRuleForms } from '../src/lib/spelling_rules_fr.js';

// [term, [form of the singular, rule ids joined by "+"]…]
const GOLDEN = [
  ['enfant', []],
  ['médecine', [['medecine', 'acute_none_nonfinal']]],
  ['siècle', [['siecle', 'grave_none'], ['siécle', 'grave_acute']]],
  ['château', [['chateau', 'circ_none']]],
  ['roi', [['roix', 'oi_oix']]],
  ['français', [['françois', 'ais_ois']]],
  ['connaissance', [['connoissance', 'ai_oi_stem'], ['conaissance', 'undouble'], ['conoissance', 'ai_oi_stem+undouble']]],
  ['cœur', [['coeur', 'lig_oe']]],
  ['coeur', [['cœur', 'oe_lig']]],
  ['temps', [['tems', 'mps_ms']]],
  ['hiver', []],
  ['théâtre', [['theâtre', 'acute_none_nonfinal'], ['théatre', 'circ_none'], ['theatre', 'acute_none_nonfinal+circ_none']]],
  ['poète', [['poete', 'grave_none'], ['poéte', 'grave_acute'], ['poëte', 'trema_poe']]],
  ['mais', [['mois', 'ais_ois']]],
  ['marché', []],
  ['étoile', [['etoile', 'acute_none_first']]],
];

for (const [term, expected] of GOLDEN) {
  test(`frenchRuleForms(${term}) gives the golden forms of the singular in order`, () => {
    const { forms, overflow } = frenchRuleForms(term);
    assert.deepEqual(forms.filter((f) => f.rules[0] !== 'plural').map((f) => [f.form, f.rules.join('+')]), expected);
    assert.deepEqual(overflow, []);
  });
}

test('the plural and the old plurals are forms too, and say so', () => {
  const plural = (term) => frenchRuleForms(term).forms.filter((f) => f.rules[0] === 'plural').map((f) => [f.form, f.rules.join('+')]);
  assert.deepEqual(plural('enfant'), [['enfants', 'plural'], ['enfans', 'plural+nts_ns']]);
  assert.deepEqual(plural('château'), [['châteaux', 'plural'], ['chateaux', 'plural+circ_none']]);
  assert.deepEqual(plural('temps'), []);
});

test('plurals follow the regular endings, and a doubtful one is never plainly a respelling', () => {
  assert.deepEqual(frenchPlurals('cheval'), ['chevaux', 'chevals']);
  assert.deepEqual(frenchPlurals('voix'), []);
  assert.deepEqual(frenchPlurals('feu'), ['feux']);
  const group = (term, form) => frenchRuleForms(term).forms.find((f) => f.form === form).group;
  assert.equal(group('cheval', 'chevals'), 'change');
  assert.equal(group('cheval', 'chevaux'), 'respell');
  assert.equal(group('sûr', 'sur'), 'change');
});

test('an irregular plural is the plural, with its old spellings', () => {
  for (const [term, plurals] of [
    ['œil', ['yeux']], ['ciel', ['cieux']], ['travail', ['travaux']], ['aïeul', ['aïeux', 'aïeuls']], ['genou', ['genoux']],
    ['bleu', ['bleus']], ['détail', ['détails']], ['clou', ['clous']],
  ]) assert.deepEqual(frenchPlurals(term), plurals, term);
  assert.ok(frenchRuleForms('Œil').forms.some((f) => f.form === 'Yeux'));
});

test('a capital stays, and a decomposed accent is found', () => {
  assert.ok(frenchRuleForms('Siècle').forms.every((f) => f.form.startsWith('S')));
  assert.deepEqual(frenchRuleForms('sie\u0300cle'), frenchRuleForms('siècle'));
});

test('naissance gets no oi, which connaissance does', () => {
  const formsOf = (w) => frenchRuleForms(w).forms.map((f) => f.form);
  assert.ok(formsOf('connaissance').includes('connoissance'));
  assert.ok(!formsOf('naissance').some((f) => f.startsWith('noi')));
});
