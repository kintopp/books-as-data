// The golden table is the spec for the Italian spelling rules: never regenerate it from the code.
// Not every form in it has been looked up in print.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { italianElided, italianSpellings, regularPlurals } from '../src/lib/spelling_rules_it.js';
import { italianFacts, longSMisread } from '../src/lib/spelling_list.js';

const GOLDEN = [
  ['studio', ['studi', 'studj', 'studii'], []],
  ['gennaio', ['gennai', 'gennajo', 'gennaj'], ['gennaro']],
  ['ieri', ['jeri'], []],
  ['notaio', ['notajo'], ['notaro', 'notari']],
  ['ufficio', ['uffici', 'ufficj', 'ufficii'], ['uffizio', 'uffizj', 'officio', 'offizio', 'uficio', 'ufizio']],
  ['giudizio', ['giudizj', 'giudizii'], ['giudicio']],
  ['storia', ['istoria', 'istorie'], []],
  ['uguale', ['eguale', 'eguali'], []],
  ['pubblico', ['pubblici'], ['publico']],
  ['immagine', ['immagini'], ['imagine', 'imagini']],
  ['nazione', ['nazioni'], ['natione', 'nazzione']],
  ['acqua', ['acque'], ['aqua', 'aque']],
  ['agricoltura', ['agricolture'], ['agricultura']],
  ['istituto', ['istituti'], ['instituto']],
];

for (const [term, respelled, changed] of GOLDEN) {
  test(`italianSpellings(${term}) has the printed forms, those that could be another word apart`, () => {
    const of = (group) => italianSpellings(term).filter((e) => e.group === group).flatMap((e) => e.forms);
    for (const f of respelled) assert.ok(of('respell').includes(f), f);
    for (const f of changed) assert.ok(of('change').includes(f), f);
    assert.ok(!changed.some((f) => of('respell').includes(f)));
  });
}

test('an i beside another vowel stays where Italian printed no j', () => {
  for (const w of ['quiete', 'chiesa', 'figlio', 'virtù']) assert.ok(!italianSpellings(w).some((e) => e.rules[0] === 'i_j' && e.forms.some((f) => /j./.test(f))), w);
});

test('plurals follow the endings, and the list has those that do not', () => {
  const plurals = (w) => italianFacts(w).plurals ?? regularPlurals(w);
  for (const [w, expected] of [
    ['arte', ['arti']], ['musica', ['musiche']], ['lago', ['laghi']], ['medico', ['medici']], ['provincia', ['province', 'provincie']], ['università', []],
    ['uomo', ['uomini']], ['problema', ['problemi']], ['teologo', ['teologi']], ['lista', ['liste']], ['principio', ['principi']], ['zio', ['zii']], ['partner', []],
  ]) assert.deepEqual(plurals(w), expected, w);
});

test('a form that is another word is known, one that only a related adjective has is not', () => {
  assert.ok(italianFacts('parto').traps.has('parti'));
  assert.ok(italianFacts('principio').traps.has('principi'));
  assert.ok(italianFacts('arto').traps.has('arti') && !italianFacts('arte').traps.has('arti'), 'arti is nearly always of arte');
  for (const [w, f] of [['nota', 'note'], ['annuncio', 'annunzio'], ['ufficio', 'officio']]) assert.ok(!italianFacts(w).traps.has(f), f);
  assert.deepEqual(longSMisread(['storia', 'sorte', 'possesso', 'sogno'], 'it'), ['ftoria', 'poffeffo', 'fogno'], 'forte is a word; fogno hardly one');
});

test('a plural takes d\' only, un\' no word in -o, and sull\' shares the long s of the word', () => {
  const { articles, prepositions } = italianElided(['arte', 'arti', 'studio'], 'arte');
  assert.deepEqual(articles, ["l'arte", "d'arte", "un'arte", "d'arti"]);
  assert.deepEqual(prepositions, ["dell'arte", "all'arte", "dall'arte", "nell'arte", "sull'arte"]);
  assert.ok(!italianElided(['uomo'], 'uomo').articles.includes("un'uomo"));
  assert.ok(italianElided(['ifola'], 'isola', 'f').prepositions.includes("full'ifola"));
});

test('the list has the spellings that no rule makes, without abbreviations and other words', () => {
  for (const [w, forms] of [['spagnolo', ['spagnuolo', 'spagnuoli']], ['imperatore', ['imperadore', 'imperadori']], ['lacrima', ['lagrima', 'lagrime']]]) {
    assert.deepEqual(italianFacts(w).spellings, [forms], w);
  }
  for (const [w, f] of [['suono', 'sono'], ['dottore', 'dott'], ['grado', 'grato'], ['abnegazione', 'annegazione'], ['notaio', 'notaro']]) {
    assert.ok(!italianFacts(w).spellings.flat().includes(f), `${w}, ${f}`);
  }
});
