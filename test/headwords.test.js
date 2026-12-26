// Dictionary headwords -> search forms (src/lib/headwords.js). The raw lemmas are
// what the services sent for these words.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headword, selectDictionaryForms } from '../src/lib/headwords.js';

test('a raw lemma is cleaned to a plain word, or refused', () => {
  const golden = [
    ['Lauʷelen', 'Lauwelen'],
    ['Lauweleⁿ', 'Lauwelen'],
    ['Lau(w)ene(n)', 'Lauwenen'],
    ['Ërdepfel', 'Erdepfel'],
    ['Meis N.', 'Meis'],
    ['Türgg I', 'Türgg'],
    ['<span class="adelung-homsign-recte-super">1</span> Kupfer', 'Kupfer'],
    ['Nacht=schatten', 'Nachtschatten'],
    ['&#x00c1;rzen&#x0113;y', 'Arzeney'],
    ['L&#x00f6;we', 'Löwe'],
    ['Dampf-Maschine', 'Dampf-Maschine'],
    ['Wasser-', null],
    ['α', null],
    ['Wort&#x110000;', null], // above the last code point, which fromCodePoint rejects by throwing
    ['a'.repeat(41), null],
    ['a', null],
  ];
  for (const [raw, expected] of golden) assert.equal(headword(raw), expected, raw);
});

const entries = (...lemmas) => lemmas.map((lemma) => ({ lemma, url: null }));
const both = ['adelung', 'campe'];
const idiotikon = (...forms) => forms.map((f) => [f, ['idiotikon']]);

const SELECTIONS = [
  {
    term: 'Lawine',
    adelung: entries('Lauwine', 'Lawine', 'L&#x00f6;we'),
    campe: entries('Lauwine', 'Lawine'),
    idiotikon: entries('Laubenen', 'Lauwelen', 'Lauʷelen', 'Lauwenen', 'Lauwi', 'Lauʷi'),
    forms: [['Lauwine', both], ...idiotikon('Laubenen', 'Lauwelen', 'Lauwenen', 'Lauwi')],
    words: ['Löwe'],
  },
  {
    term: 'Kartoffel',
    adelung: entries('Artoffel', 'Cartoffel', 'Erdtoffel', 'Kartoffel', 'Tartuffel'),
    campe: entries('Artoffel', 'Erdtoffel', 'Kartoffelnase', 'Nacht=schatten', 'Pantoffel', 'Tartüffel', 'Toffel'),
    idiotikon: entries('Ërdepfel', 'Hërdöpfel'),
    forms: [
      ['Cartoffel', ['adelung']], ['Artoffel', both], ['Erdtoffel', both], ['Tartuffel', ['adelung']],
      ['Pantoffel', ['campe']], ['Tartüffel', ['campe']], ...idiotikon('Erdepfel', 'Herdöpfel'),
    ],
    words: ['Nachtschatten', 'Toffel'],
  },
  {
    term: 'Mais',
    adelung: entries('Mais', 'Mehr', 'Mein', 'Meiß'),
    campe: entries('Maisdieb', 'Türkenkorn', 'Weizen'),
    idiotikon: entries('Meis N.', 'Meiss', 'Meiss'),
    forms: [['Meiß', ['adelung']], ...idiotikon('Meis', 'Meiss')],
    words: ['Mehr', 'Mein', 'Türkenkorn', 'Weizen'],
  },
  {
    term: 'Heirat',
    adelung: [],
    campe: [],
    idiotikon: entries('Heirat', 'Hirat', 'Hürat'),
    forms: idiotikon('Hirat', 'Hürat'),
    words: [],
  },
];

for (const { term, forms, words, ...replies } of SELECTIONS) {
  test(`the entries for ${term} split into its spellings and other words`, () => {
    const got = selectDictionaryForms(term, replies);
    assert.deepEqual(got.forms.map((f) => [f.form, f.sources]), forms);
    assert.deepEqual(got.words, words);
  });
}

test('a form listed by several dictionaries keeps the first link; a verb beside a noun is dropped', () => {
  const { forms } = selectDictionaryForms('Heirat', {
    adelung: [{ lemma: 'Heyrath', url: 'https://woerterbuchnetz.de/?a' }],
    campe: [],
    idiotikon: [
      { lemma: 'Heyrath', url: 'https://digital.idiotikon.ch/p/lem/1' },
      { lemma: 'hiraten', url: 'https://digital.idiotikon.ch/p/lem/2' },
    ],
  });
  assert.deepEqual(forms, [{ form: 'Heyrath', sources: ['adelung', 'idiotikon'], url: 'https://woerterbuchnetz.de/?a' }]);
});

test('a term typed in lowercase keeps the capitalised headwords', () => {
  const { forms } = selectDictionaryForms('heirat', {
    adelung: [], campe: [], idiotikon: [{ lemma: 'Hürat', url: null }, { lemma: 'hiraten', url: null }],
  });
  assert.deepEqual(forms.map((f) => f.form), ['Hürat', 'hiraten']);
});
