// The word lists behind sgbr_spelling_variants and the search hint, as the lookup serves
// them. The expected words are common ones that any rebuild of the lists must still give.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { latinHeadwords, latinSpellings, longSAsF, longSMisread, listedSpellings } from '../src/lib/spelling_list.js';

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

test('a spelling of the verb alone is not sure for the noun it shares its letters with', () => {
  const find = (term, form) => listedSpellings(term).forms.find((f) => f.form === form);
  for (const [term, form] of [['Macht', 'Machet'], ['Stand', 'Stund'], ['Verstand', 'Verstund'], ['Widerstand', 'Widerstund']]) {
    assert.deepEqual([find(term, form).sure, find(term, form).ambiguous], [false, true], form);
  }
  for (const [term, form] of [['Samt', 'Sammet'], ['Zimt', 'Zimmet'], ['Heirat', 'Heirath']]) assert.ok(find(term, form).sure, form);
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

test('a French plural that is a word of its own is a trap, also for a word that LEM17 lacks', () => {
  for (const [term, plural] of [['moi', 'mois'], ['tapi', 'tapis'], ['mai', 'mais']]) assert.ok(listedSpellings(term, 'fr').traps.has(plural), plural);
  for (const [term, plural] of [['roi', 'rois'], ['enfant', 'enfants']]) assert.ok(!listedSpellings(term, 'fr').traps.has(plural), plural);
});

test('a French word gives the spellings of both lists, and only the counted one can be sure', () => {
  const { forms } = listedSpellings('savoir', 'fr');
  assert.deepEqual([...new Set(forms.map((f) => f.origin))], ['lem17', 'wikisource']);
  assert.ok(forms.some((f) => f.form === 'sçavoir' && f.origin === 'lem17' && f.sure));
  assert.ok(forms.filter((f) => f.origin === 'wikisource').every((f) => !f.sure));
  assert.ok(listedSpellings('enfant', 'fr').forms.some((f) => f.form === 'enfans'));
  assert.ok(listedSpellings('mur', 'fr').forms.every((f) => f.form !== 'mur'));
});

test('a Latin word gives its spellings with their endings, its own endings first', () => {
  const [own, ...others] = latinSpellings('lacrima');
  assert.equal(own.kind, 'own');
  assert.ok(['lacrimae', 'lacrimis', 'lacrimas'].every((f) => own.forms.includes(f)));
  for (const s of ['lacryma', 'lachryma']) {
    const group = others.find((g) => g.forms.includes(s));
    assert.ok(group?.sure, s);
    assert.ok(group.forms.includes(`${s}s`), `${s}s`);
  }
});

test('Latin is looked up under j or i and v or u, and answers with the letters of print', () => {
  const forms = latinSpellings('silva').flatMap((g) => g.forms);
  assert.ok(['silva', 'sylva', 'sylvae'].every((f) => forms.includes(f)));
  assert.deepEqual(latinSpellings('silua'), latinSpellings('silva'));
  assert.ok(latinSpellings('maior').flatMap((g) => g.forms).includes('major'));
  assert.ok(latinSpellings('Silva').flatMap((g) => g.forms).every((f) => f.startsWith('S')));
});

test('a Latin form printed with u or i is offered with the v or j of later print too', () => {
  for (const [term, forms] of [
    ['salvator', ['salvator', 'salvatoris', 'salvatori', 'salvatorem']], ['evangelium', ['evangelia', 'evangeliorum', 'evangeliis']],
    ['iudex', ['judici', 'judicum']], ['iuvenis', ['juvenis', 'iuvenis']], ['magnus', ['majores']],
  ]) {
    const all = latinSpellings(term).flatMap((g) => g.forms);
    assert.deepEqual(forms.filter((f) => !all.includes(f)), [], term);
  }
  const letters = ['aqua', 'lingua'].flatMap((w) => latinSpellings(w).filter((g) => g.kind === 'own').flatMap((g) => g.forms)).join('');
  assert.doesNotMatch(letters, /v/);
});

test('a Latin spelling that is another word, or that only a rule makes, is not sure', () => {
  const unsure = (term, form) => latinSpellings(term).find((g) => g.forms.includes(form))?.sure === false;
  assert.ok(unsure('anus', 'annus'));
  assert.ok(unsure('caecus', 'coecus'));
  assert.ok(unsure('hilum', 'illum'), 'a pronoun is another word too');
  assert.ok(!latinSpellings('palma').some((g) => g.sure && g.forms.includes('parma')));
});

test('an ending that belongs to a commoner word is not sure', () => {
  const sure = (term) => latinSpellings(term).filter((g) => g.sure).flatMap((g) => g.forms);
  for (const other of ['literis', 'litera', 'litis', 'lite']) assert.ok(!sure('litus').includes(other), other);
  assert.ok(['litora', 'litore'].every((f) => sure('litus').includes(f)));
  assert.ok(['lacrimas', 'lacrimis'].every((f) => sure('lacrima').includes(f)), 'the verb lacrimare is rarer');
});

test('a Latin word is sure of the endings it takes, and of no other word built on its stem', () => {
  const sure = (term) => latinSpellings(term).filter((g) => g.sure).flatMap((g) => g.forms);
  for (const [term, own, others] of [
    ['ager', ['agri', 'agro', 'agrum', 'agris'], ['agere', 'agre']],
    ['rex', ['regis', 'regem', 'reges', 'regibus'], ['regia', 'regium', 'rica']],
    ['pater', ['patris', 'patrem', 'patres'], ['patria', 'patere', 'patrium']],
    ['miles', ['militis', 'milites'], ['militia', 'milem']],
    ['orator', ['oratoris', 'oratorem'], ['oratoria', 'oratorium']],
    ['iudex', ['judicis', 'judicem'], ['judicium', 'judicia', 'iudicium']],
    ['mos', ['moris', 'mores', 'moribus'], ['mota', 'motis']],
    ['corpus', ['corporis', 'corpora'], []],
    ['chirurgus', ['chirurgi', 'chirurgum'], []],
  ]) {
    const forms = sure(term);
    assert.deepEqual(own.filter((f) => !forms.includes(f)), [], `${term}: its own endings`);
    assert.deepEqual(others.filter((f) => forms.includes(f)), [], `${term}: another word's forms`);
  }
});

test('endings of a second word with the same dictionary form are apart, and not sure', () => {
  for (const [term, own, others] of [
    ['contractus', ['contractu', 'contractuum'], ['contracta', 'contractis', 'contracto', 'contractae', 'contractam', 'contractas', 'contracte']],
    ['status', ['statu', 'statuum'], ['stata', 'statas']],
    ['cultus', ['cultu', 'cultui'], ['culta', 'cultissima', 'cultiores']],
    ['fides', ['fidei', 'fidem'], ['fidibus', 'fidium', 'fidis']],
    ['synodus', ['synodi', 'synodum'], ['synodontis', 'synodontes', 'synodonte']],
    ['filius', ['filii', 'filium'], ['filia', 'filiam', 'filiae', 'filias']],
    ['dominus', ['domini', 'dominum'], ['domina', 'dominae', 'dominam']],
    ['distinctus', ['distincta', 'distincti'], []],
    ['frons', [], ['frontis', 'frondis']],
    ['omnis', ['omnia', 'omnium'], []],
  ]) {
    const groups = latinSpellings(term);
    const sure = groups.filter((g) => g.sure).flatMap((g) => g.forms);
    assert.deepEqual(own.filter((f) => !sure.includes(f)), [], `${term}: its own endings`);
    assert.deepEqual(others.filter((f) => sure.includes(f)), [], `${term}: its namesake's`);
    assert.ok(others.every((f) => groups.some((g) => g.kind === 'own' && g.forms.includes(f))), `${term}: still offered`);
  }
  assert.ok(!latinSpellings('anima').some((g) => g.forms.includes('animad')), 'half of animadvertere');
});

test('a scholarly word that the Latin dictionaries lack has its endings and old spellings', () => {
  const sure = (term) => latinSpellings(term).filter((g) => g.sure).flatMap((g) => g.forms);
  for (const [term, forms] of [
    ['chemia', ['chemiae', 'chymia', 'chymiae']], ['chymicus', ['chymica', 'chemicus', 'chemica']], ['chemicus', ['chymicus']],
    ['pharmacopoea', ['pharmacopoeam', 'pharmacopaea']], ['oesophagus', ['oesophagi', 'aesophagus']],
    ['phaenomenon', ['phaenomena', 'phoenomena']], ['larynx', ['laryngis', 'larynge']], ['venaesectio', ['venaesectione']],
  ]) assert.deepEqual(forms.filter((f) => !sure(term).includes(f)), [], term);
  assert.deepEqual(latinHeadwords('oesophagum'), ['oesophagus']);
});

test('words of theology and law known from single prints are offered, but never as sure', () => {
  for (const [term, forms] of [
    ['usucapio', ['usucapionem', 'usucapionum']], ['heterodoxus', ['heterodoxi']], ['christianismus', ['christianismi']],
    ['eucharistia', ['eucharistiam']], ['transsubstantiatio', ['transsubstantiationem', 'transubstantiatio']],
    ['ususfructus', ['ususfructum', 'usufructus']], ['testator', ['testatorem', 'testatoribus']],
    ['iusiurandum', ['jurejurando', 'jurisjurandi', 'iurisiurandi']], ['iurisconsultus', ['jureconsulti', 'iureconsultos']],
  ]) {
    const groups = latinSpellings(term);
    const unsure = groups.filter((g) => !g.sure).flatMap((g) => g.forms);
    assert.deepEqual(forms.filter((f) => !unsure.includes(f)), [], term);
  }
  assert.deepEqual(['usucapionem', 'christianismi', 'eucharistiam', 'testatorem', 'jurejurando'].map((w) => latinHeadwords(w)),
    [['usucapio'], ['christianismus'], ['eucharistia'], ['testator'], ['iusiurandum']]);
});

test('a Latin ending leads back to its dictionary form, and never by an ending that is in doubt', () => {
  assert.deepEqual(latinHeadwords('judicis'), ['iudex']);
  assert.deepEqual(latinHeadwords('Lacrimis'), ['Lacrima']);
  assert.deepEqual(latinHeadwords('agere'), []);
  assert.deepEqual(latinHeadwords('lacrima'), [], 'a dictionary form is looked up as it is');
  assert.deepEqual(['filiam', 'dominam', 'synodum', 'foliis', 'primis', 'salvatoris'].map((w) => latinHeadwords(w)[0]),
    ['filia', 'domina', 'synodus', 'folium', 'primus', 'saluator']);
  assert.ok(['filiam', 'dominam'].every((w) => latinHeadwords(w).length === 1));
  assert.deepEqual(latinHeadwords('frontis'), ['frons'], 'in doubt between two words, but of one dictionary form');
});

test('an ending of several Latin words names all of them, also one that the list doubts', () => {
  for (const [term, heads] of [
    ['testatorum', ['testator', 'testatus']], ['peccatorum', ['peccator', 'peccatum']], ['rei', ['res', 'reus']],
    ['Artis', ['Ars', 'Artus']], ['belli', ['bellis', 'bellum', 'bellus']], ['contractam', ['contracta', 'contractus']],
  ]) assert.deepEqual(latinHeadwords(term), heads);
  for (const [term, head] of [['deum', 'deus'], ['jura', 'ius'], ['dogmatum', 'dogma']]) {
    assert.deepEqual(latinHeadwords(term), [head]);
    assert.ok(latinSpellings(term).length, `${term} keeps its own line`);
  }
  assert.deepEqual(latinSpellings('rei'), [], 'names are no spellings');
});

test('OCR reads every s but a final one as f, and no such form is a Latin word itself', () => {
  assert.equal(longSAsF('possessionibus'), 'poffeffionibus');
  assert.deepEqual(longSMisread(['possessio', 'causis', 'aqua', 'aquis'], 'la'), ['poffeffio', 'caufis']);
  assert.deepEqual(longSMisread(['Sanctus'], 'la'), ['Fanctus'], 'a capital does not hide the misread letter: search folds case');
  assert.deepEqual(
    longSMisread(['question', 'sorte', 'ferment', 'serment', 'seroit', 'saint', 'chose', 'assuré'], 'fr'), ['queftion', 'chofe', 'affuré'],
    'forte, ferment, feroit and faint are words; chofe is one for bumblebees only',
  );
  assert.deepEqual(longSMisread(['sero', 'saxo', 'fides'], 'la'), []);
});

test('an unknown French or Latin word gives nothing', () => {
  for (const w of ['xyzzy', 'hasOwnProperty', '__proto__', "aujourd'hui"]) {
    assert.deepEqual(listedSpellings(w, 'fr'), { forms: [], traps: new Set() }, w);
    assert.deepEqual(latinSpellings(w), [], w);
  }
});

test('every line of the French, Latin, Italian and English lists is well formed', () => {
  const fr = '[a-zàâäçéèêëîïôöùûüÿœæ]{2,40}';
  const la = '(?:l\\??|r|=\\?|=|>):[a-z]*:[a-z]*(?:,[a-z]*)*';
  const wellFormed = {
    'french-wikisource.tsv': new RegExp(`^${fr}(?:\\t${fr})+$`),
    'french-lem17.tsv': new RegExp(`^${fr}(?:\\t${fr}:\\d+:(?:[5-9]\\d|100))+$`),
    'french-rule-traps.tsv': new RegExp(`^${fr}(?:\\t${fr})+$`),
    'latin-long-s-traps.tsv': /^[a-z]*f[a-z]+$/,
    'italian-plurals.tsv': /^[a-zàèéìòù]{2,40}(?:\t[a-zàèéìòù]{2,40})*$/,
    'italian-rule-traps.tsv': /^[a-zàèéìòù]{2,40}(?:\t[a-zàèéìòù]{2,40})+$/,
    'italian-spellings.tsv': /^[a-zàèéìòù]{4,40}(?:\t[a-zàèéìòù]{4,40}(?:,[a-zàèéìòù]{4,40})*)+$/,
    'english-long-s-traps.tsv': /^[a-z]*f[a-z]+$/,
    'italian-long-s-traps.tsv': /^[a-zàèéìòù]*f[a-zàèéìòù]+$/,
    'latin-spellings.tsv': new RegExp(`^[a-ik-tu-z]{2,40}(?:\\t${la})+$`),
  };
  for (const [name, re] of Object.entries(wellFormed)) {
    assert.deepEqual(linesOf(name).filter((l) => !re.test(l)).slice(0, 5), [], name);
  }
});
