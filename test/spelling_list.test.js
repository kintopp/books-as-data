// The word lists behind sgbr_spelling_variants and the search hint, as the lookup serves
// them. The expected words are common ones that any rebuild of the lists must still give.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { listedSpellings } from '../src/lib/spelling_list.js';

const formsOf = (term) => listedSpellings(term).forms.map((f) => f.form);
const linesOf = (name) => readFileSync(new URL(`../src/data/${name}`, import.meta.url), 'utf8').trimEnd().split('\n');

test('a modern word gives its printed spellings in the case it was asked in', () => {
  assert.deepEqual(formsOf('Heirat'), ['Heirath', 'Heyrath', 'Heurath']);
  assert.deepEqual(formsOf('heirat'), ['heirath', 'heyrath', 'heurath']);
  assert.ok(formsOf('Gefa\u0308ngnis').includes('Gefängniß'), 'a decomposed umlaut is found too');
});

test('a word typed under the other ss/ß spelling finds the word, itself left out', () => {
  assert.equal(formsOf('Strasse')[0], 'Straße');
  assert.equal(formsOf('Schloß')[0], 'Schloss');
  for (const w of ['Strasse', 'Straße', 'Schloß', 'Schloss']) assert.ok(!formsOf(w).includes(w), w);
});

test('Masse and Maße stay two words', () => {
  assert.ok(!formsOf('Masse').some((f) => f.includes('ß')));
  assert.ok(!formsOf('Maße').includes('Masse'));
  assert.ok(listedSpellings('Masse').traps.has('maße'));
  assert.ok(listedSpellings('Maße').traps.has('masse'));
});

test('an unknown word, a phrase and a property name give nothing', () => {
  for (const w of ['Xyzzy', 'Dampf-Maschine', 'constructor', '__proto__']) {
    assert.deepEqual(listedSpellings(w), { forms: [], traps: new Set() }, w);
  }
});

test('every line of the lists is well formed and gives no word as its own spelling', () => {
  const word = '[a-zß-öø-ÿ]{2,40}';
  const spellings = new RegExp(`^${word}(?:\\t${word}:\\d+:(?:[5-9]\\d|100))*$`);
  const traps = new RegExp(`^${word}(?:\\t${word})+$`);
  const bad = [
    ...linesOf('german-spellings.tsv').filter((l) => !spellings.test(l) || l.split('\t').slice(1).some((f) => f.split(':')[0] === l.split('\t')[0])),
    ...linesOf('german-rule-traps.tsv').filter((l) => !traps.test(l)),
  ];
  assert.deepEqual(bad.slice(0, 5), []);
});
