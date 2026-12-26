// The golden table is the spec for the spelling rules: never regenerate it from the code.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { germanLongS, ruleForms } from '../src/lib/spelling_rules.js';

// [term, [form, rule ids joined by "+"]…]
const GOLDEN = [
  ['Heirat', [['Heirath', 't_th'], ['Heyrat', 'ei_ey'], ['Heurat', 'ei_eu'], ['Heyrath', 't_th+ei_ey'], ['Heurath', 't_th+ei_eu']]],
  ['Gefängnis', [['Gefängniß', 'nis_nisz'], ['Gefängnuß', 'nis_nusz'], ['Gefengnis', 'ae_e'], ['Gefängniss', 'nis_nisz+sz_ss'],
    ['Gefengniß', 'nis_nisz+ae_e'], ['Gefengnuß', 'nis_nusz+ae_e'], ['Gefengniss', 'ae_e+s_ss']]],
  ['Pocken', [['Poken', 'ck_k_tz_z']]],
  ['Lawine', []],
  ['Kartoffel', [['Cartoffel', 'k_c']]],
  ['Mais', [['Mays', 'ai_ay'], ['Maiss', 's_ss'], ['Mayss', 'ai_ay+s_ss']]],
  ['Steuer', []],
  ['Hebamme', []],
  ['Dampfmaschine', []],
  ['Arznei', [['Arzney', 'ei_ey'], ['Artznei', 'z_tz'], ['Arzenei', 'insert_e'], ['Arzneu', 'ei_eu'], ['Artzney', 'ei_ey+z_tz'],
    ['Arzeney', 'ei_ey+insert_e'], ['Artzenei', 'z_tz+insert_e'], ['Artzneu', 'z_tz+ei_eu'], ['Arzeneu', 'insert_e+ei_eu']]],
  ['Feier', [['Feyer', 'ei_ey'], ['Feuer', 'ei_eu']]],
  ['Ähre', [['Ehre', 'ae_e']]],
  ['Tür', [['Thür', 't_th'], ['Tuer', 'uuml_ue'], ['Thuer', 't_th+uuml_ue']]],
  ['Masse', [['Maße', 'ss_sz_mid']]],
  ['Maße', [['Masse', 'sz_ss']]],
  ['Straße', [['Strasse', 'sz_ss']]],
  ['Schloss', [['Schloß', 'ss_sz']]],
  ['Zeugnis', [['Zeugniß', 'nis_nisz'], ['Zeugnuß', 'nis_nusz'], ['Zeugniss', 'nis_nisz+sz_ss']]],
  ['Haken', [['Hacken', 'k_ck']]],
  ['Tor', [['Thor', 't_th']]],
  ['Tat', [['That', 't_th']]],
  ['Wehmutter', []],
  ['Gesetz', [['Gesez', 'ck_k_tz_z'], ['Gessetz', 's_ss'], ['Gessez', 'ck_k_tz_z+s_ss']]],
  ['Zweck', [['Zwek', 'ck_k_tz_z']]],
  ['Grundstücksatz', [['Grundstüksaz', 'ck_k_tz_z'], ['Grundstuecksatz', 'uuml_ue'], ['Grundstueksaz', 'ck_k_tz_z+uuml_ue']]],
  ['Nachtzeit', [['Nachtzeith', 't_th'], ['Nachtzeyt', 'ei_ey'], ['Nachtzeut', 'ei_eu'], ['Nachtzeyth', 't_th+ei_ey'], ['Nachtzeuth', 't_th+ei_eu']]],
  ['Hacken', [['Haken', 'ck_k_tz_z']]],
];

for (const [term, expected] of GOLDEN) {
  test(`ruleForms(${term}) gives the golden forms in order`, () => {
    const { forms, overflow } = ruleForms(term);
    assert.deepEqual(forms.map((f) => [f.form, f.rules.join('+')]), expected);
    assert.deepEqual(overflow, []);
  });
}

test('ruleForms caps at 14 forms and reports the rest as overflow, in order', () => {
  const { forms, overflow } = ruleForms('Kreisarzneiteilmasse');
  assert.equal(forms.length, 14);
  assert.deepEqual([forms[0].form, forms[0].rules], ['Kreysarzneyteylmasse', ['ei_ey']]);
  assert.deepEqual([forms[13].form, forms[13].rules], ['Creissarzneiteilmasse', ['k_c', 's_ss']]);
  assert.deepEqual(overflow.map((f) => f.form), [
    'Kreusartzneuteulmasse', 'Kreisartzneiteilmaße', 'Kreissartzneiteilmasse',
    'Kreusarzneuteulmaße', 'Kreussarzneuteulmasse', 'Kreissarzneiteilmaße',
  ]);
});

test('a lower-case term gives lower-case forms', () => {
  assert.deepEqual(ruleForms('heirat').forms.map((f) => f.form), ['heirath', 'heyrat', 'heurat', 'heyrath', 'heurath']);
});

test('a form is "change" when any rule behind it can change the word', () => {
  const group = (term, form) => ruleForms(term).forms.find((f) => f.form === form).group;
  assert.equal(group('Heirat', 'Heurath'), 'change');
  assert.equal(group('Heirat', 'Heyrath'), 'respell');
  assert.equal(group('Mais', 'Mays'), 'respell');
  assert.equal(group('Mais', 'Maiss'), 'change');
  assert.equal(group('Schloss', 'Schloß'), 'respell');
  assert.equal(group('Masse', 'Maße'), 'change');
  assert.equal(group('Gefängnis', 'Gefängniss'), 'respell', 'a respelling reaches it too');
});

test('the long s stands where Fraktur has it, and not at the end of a part of the word', () => {
  const pairs = {
    Verfassung: 'Verfaſſung', Wissenschaft: 'Wiſſenſchaft', Gastmahl: 'Gaſtmahl', Geschichtsbuch: 'Geſchichtsbuch',
    Kriegsdienst: 'Kriegsdienſt', Aussicht: 'Ausſicht', ausser: 'auſſer', Krankheitsstoff: 'Krankheitsſtoff',
    Weisheit: 'Weisheit', Schweiz: 'Schweiz', Haus: 'Haus',
  };
  assert.deepEqual(Object.fromEntries(Object.keys(pairs).map((w) => [w, germanLongS(w)])), pairs);
});
