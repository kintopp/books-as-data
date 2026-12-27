#!/usr/bin/env node
// Builds the Italian word lists in src/data/. Run by hand, never by the build or by CI.
// Rerun it after a change to src/lib/spelling_rules_it.js, since all four are computed from the rules.
//
//   node scripts/build-spellings-it.mjs <morph-it_048.txt> <LiITA_lemmabank_database.sql> [--out DIR]
//
// <morph-it_048.txt>  from https://docs.sslmit.unibo.it/doku.php?id=resources:morph-it (Latin-1)
// <LiITA_lemmabank_database.sql>  unzipped, from https://github.com/LiITA-LOD/LiITA_LemmaBank

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { italianSpellings, regularPlurals } from '../src/lib/spelling_rules_it.js';
import { longSAsF } from '../src/lib/spelling_list.js';

const { values, positionals: [source, dump] } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' } } });
if (!source || !dump) throw new Error('usage: build-spellings-it.mjs <morph-it_048.txt> <LiITA_lemmabank_database.sql> [--out DIR]');
const out = resolve(values.out ?? join(dirname(fileURLToPath(import.meta.url)), '../src/data'));

const countsOf = (name) => new Map(readFileSync(new URL(name, import.meta.url), 'utf8').split('\n')
  .filter((l) => l && !l.startsWith('#')).map((l) => l.split('\t')).map(([word, ...n]) => [word, n.map(Number)]));
// A shared plural counts as the word's own where the other nouns together are in at most this share of its records.
const MAX_OTHER_NOUNS = 0.2;
const nounCounts = countsOf('./italian-noun-counts.tsv');
const isMostly = (word, rivals) => [word, ...rivals].every((w) => nounCounts.has(w))
  && rivals.reduce((n, w) => n + nounCounts.get(w)[0], 0) <= nounCounts.get(word)[0] * MAX_OTHER_NOUNS;
// As for French (build-spellings-fr.mjs): a form that hardly any book of after 1850 prints is a misread long s.
const ALL_RECORDS = { early: 3481, late: 6982 };
const MAX_LATE_SHARE = 0.03;
const misreadOnly = new Set([...countsOf('./italian-long-s-counts.tsv')]
  .filter(([, [early, late]]) => late / ALL_RECORDS.late <= (early / ALL_RECORDS.early) * MAX_LATE_SHARE).map(([form]) => form));

const isWord = (w) => /^[a-zàèéìòù]{2,40}$/.test(w);
const lemmas = new Map(); // form -> every lemma it belongs to
const nouns = new Map(); // form -> its nouns; an adjective beside a noun (noto, nota) is no other word
const notNouns = new Set(); // forms with a reading that is neither noun nor adjective
const plurals = new Map(); // noun or adjective -> its plurals, the masculine ones of an adjective
const add = (map, key, value) => map.set(key, (map.get(key) ?? new Set()).add(value));
for (const line of readFileSync(source, 'latin1').split('\n')) {
  const [form, lemma, tag] = line.trimEnd().split('\t');
  if (!tag || !isWord(form) || !isWord(lemma)) continue;
  add(lemmas, form, lemma);
  const noun = tag.startsWith('NOUN');
  if (!noun && !tag.startsWith('ADJ')) notNouns.add(form);
  if (!noun && !tag.startsWith('ADJ:pos')) continue;
  if (noun) add(nouns, form, lemma);
  if (!plurals.has(lemma)) plurals.set(lemma, new Set());
  if (noun ? tag.endsWith(':p') : tag.endsWith('+m+p')) plurals.get(lemma).add(form);
}

const others = (map, form, word) => [...(map.get(form) ?? [])].filter((l) => l !== word);
const isShared = (form, word) => others(nouns, form, word).length > 0 && !isMostly(word, others(nouns, form, word));
// Where the changed form is a word of its own too, it is nearly always this one (annuncio, annunzio).
const SAME = new Set(['cio_zio', 'zio_cio', 'ist_inst', 'uffi_offi']);
const pluralLines = [];
const ruleForms = new Map(); // word -> every form that the rules make of it, itself included
const trapLines = [];
const longS = new Set();
for (const [word, known] of [...plurals].sort(([a], [b]) => (a < b ? -1 : 1))) {
  // Foreign plurals (partners, hobbies) mostly find foreign words.
  const real = [...known].filter((p) => p !== word && /[aeiouàèéìòù]$/.test(p)).sort();
  // The rules make the -ii of principii themselves, beside principi.
  const ruled = regularPlurals(word);
  const madeAnyway = /.{3}io$/.test(word) ? [`${word.slice(0, -2)}ii`] : [];
  // Old -cie beside -ce is no mistake of the rule.
  const isRight = real.every((p) => [...ruled, ...madeAnyway].includes(p)) && (/[cg]ia$/.test(word) || madeAnyway.length > 0 || ruled.every((p) => known.has(p)));
  if (known.size && !isRight) pluralLines.push([word, ...real].join('\t'));
  const entries = italianSpellings(word, known.size && !isRight ? real : ruled);
  ruleForms.set(word, new Set([word, ...entries.flatMap((e) => e.forms)]));
  const trapped = entries.flatMap(({ forms, rules, group }) => forms.filter((f) => (
    group === 'change' ? !SAME.has(rules[0]) && others(lemmas, f, word).length > 0 : rules[0] === 'plural' && isShared(f, word))));
  if (trapped.length) trapLines.push([word, ...trapped].join('\t'));
  for (const form of [word, ...entries.flatMap((e) => e.forms)]) {
    const misread = longSAsF(form);
    if (misread !== form && lemmas.has(misread) && !misreadOnly.has(misread)) longS.add(misread);
  }
}
// Spellings that LiITA lists under one entry and that no rule makes (spagnolo, spagnuolo).
const fieldsOf = (row) => [...row.matchAll(/NULL|-?\d+|'((?:[^'\\]|\\.|'')*)'/g)].map((m) => m[1] ?? m[0]);
const tableRows = (sql, table) => {
  const columns = [...sql.match(new RegExp(`CREATE TABLE \`${table}\` \\(([^;]*);`))[1].matchAll(/^ {2}`(\w+)`/gm)].map((m) => m[1]);
  return sql.split('\n').filter((l) => l.startsWith(`INSERT INTO \`${table}\` `))
    .flatMap((l) => l.match(/\((?:NULL|-?\d+|'(?:[^'\\]|\\.|'')*'|,)+\)/g))
    .map((r) => Object.fromEntries(fieldsOf(r).map((v, i) => [columns[i], v])));
};
const sql = readFileSync(dump, 'utf8');
const isNoun = new Set(tableRows(sql, 'lemma').filter((r) => /NOUN|ADJ/.test(r.upostag)).map((r) => r.id_lemma));
const groups = new Map();
// Shorter ones are mostly other words, and those that end in a consonant abbreviations.
const isUsable = (w) => isWord(w) && w.length >= 4 && /[aeiouàèéìòù]$/.test(w);
for (const { id_lemma: id, wr } of tableRows(sql, 'lemma_wr')) {
  if (isNoun.has(id) && isUsable(wr.toLowerCase())) add(groups, id, wr.toLowerCase());
}
const notSame = new Set(readFileSync(new URL('./italian-not-same.tsv', import.meta.url), 'utf8').split('\n')
  .filter((l) => l && !l.startsWith('#')).flatMap((l) => [l, l.split('\t').reverse().join('\t')]));
const spellings = new Map();
for (const group of groups.values()) {
  const isAnother = (form) => notNouns.has(form) || [...(lemmas.get(form) ?? [])].some((l) => !group.has(l));
  for (const word of group) {
    if (!plurals.has(word)) continue;
    const made = ruleForms.get(word);
    for (const other of group) {
      if (made.has(other) || word.startsWith(other) || notSame.has(`${word}\t${other}`) || isAnother(other)) continue;
      const ends = (plurals.has(other) ? [...plurals.get(other)] : regularPlurals(other)).filter((f) => f !== other && /[aeiouàèéìòù]$/.test(f) && !made.has(f) && !isAnother(f));
      add(spellings, word, [other, ...ends.sort()].join(','));
    }
  }
}

const write = (name, lines) => {
  writeFileSync(join(out, name), `${lines.join('\n')}\n`);
  console.log(`${name}: ${lines.length} lines`);
};
write('italian-plurals.tsv', pluralLines);
write('italian-rule-traps.tsv', trapLines);
write('italian-long-s-traps.tsv', [...longS].sort());
write('italian-spellings.tsv', [...spellings].sort(([a], [b]) => (a < b ? -1 : 1)).map(([word, forms]) => [word, ...[...forms].sort()].join('\t')));
