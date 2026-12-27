// Rule-derived period, British and American spellings of an English word, for sgbr_spelling_variants. The
// groups mean what they mean for German: a `change` rule can yield another word, so its forms need a look.

const list = (s) => s.trim().split(/\s+/);
const either = (s) => `(?:${list(s).join('|')})`;

const IRREGULAR = new Map(list(`man:men woman:women child:children foot:feet tooth:teeth goose:geese mouse:mice louse:lice ox:oxen
  life:lives wife:wives knife:knives leaf:leaves loaf:loaves half:halves self:selves thief:thieves shelf:shelves wolf:wolves calf:calves
  sheaf:sheaves phenomenon:phenomena phaenomenon:phaenomena genus:genera`).map((p) => p.split(':')));

/** The plurals that the ending of a noun suggests; none for a word in -s that is no -ss, -is or -us. */
export function englishPlurals(word) {
  const w = word.toLowerCase();
  if (IRREGULAR.has(w)) return [IRREGULAR.get(w)];
  if (/.{2}man$/.test(w) && !/(?:hu|ger|ro|nor|mussul|talis|otto|turko|turco|brah|sha|cai|dol|het)man$|^(?:le|drago|hanu|ata|to|fir|cay|des)man$/.test(w)) return [w.replace(/an$/, 'en')];
  if (/[sx]is$/.test(w)) return [w.replace(/is$/, 'es')];
  if (/(?:mon|epo|stoma|patriar|monar)ch$/.test(w)) return [`${w}s`];
  if (/(?:ss|(?<!o)us|x|z|sh|ch)$/.test(w)) return [`${w}es`];
  if (/s$/.test(w)) return [];
  // Adjectives, which have none: enclosed, organised.
  if (/.{2}[^aeiou]ed$/.test(w) && !/hundred$/.test(w)) return [];
  if (/(?:[^aeiou]|qu)y$/.test(w)) return [w.replace(/y$/, 'ies')];
  // Both were printed: monkeys, monkies.
  if (/[aeiou].*[^aeiou]ey$/.test(w)) return [`${w}s`, w.replace(/ey$/, 'ies')];
  if (/[^aeiou]o$/.test(w)) return [`${w}s`, `${w}es`];
  return [`${w}s`];
}

// Closed lists of stems, since a free rule makes other words (four/for, metre/meter, prise/prize).
const OUR = `(?<=^(?:dis|un|mis|en)?${either(`arb ard arm behavi cand clam clang col demean dol endeav fav ferv flav glam harb hon hum lab
  misdemean neighb od parl ranc rig rum sav savi splend succ tum val vap vig`)})`;
const OLD_OUR = `(?<=^${either('ambassad ancest auth conquer emper err exteri govern horr inferi interi mirr posteri superi ten terr')})`;
const RE = `(?<=^${either('accout amphitheat calib cent centimet fib goit kilomet lacklust lit lust meag millimet mit nit och sab saltpet scept sepulch somb spect theat')})`;
const DOUBLE_L = `(?<=^(?:un)?${either(`cancel carol chisel council counsel duel enamel equal grovel jewel level libel marshal marvel model panel
  pencil quarrel rival signal travel tunnel parallel`)})`;
const L_ENDING = '(?=(?:e[rd]|or|ing|ous|ery|ist)s?$)';
const NCE = `(?<=^${either('def off pret lic exp recomp susp')}en)`;
const EN = `(?=n${either('clos cumb dors dow gulf list quir roll shrin tire title trap treat trench trust')})`;
const ABLE = `(?<=^(?:un|im|re)?${either('advis blam lik mov nam rat sal siz tam')})`;

// Learned words that American spelling writes with e.
const AE = list(`anaem:anem anaesth:anesth leukaem:leukem haemo:hemo haemat:hemat gynaec:gynec aetiol:etiol paediat:pediat faec:fec orthopaed:orthoped
  palaeo:paleo archaeo:archeo aeon:eon coenob:cenob oedem:edem oesoph:esoph foet:fet mediaev:mediev caesar:cesar`).map((p) => p.split(':'));

const swap = (from, to) => (w) => w.replace(new RegExp(from), to);
const both = (at, a, b, after = '') => [swap(`${at}${a}${after}`, b), swap(`${at}${b}${after}`, a)];
const IZE_ENDING = '(?=(?:e[drs]?|ers|ing|able|ations?|ational|ements?|an[ts]?|ances?)$)';

// What a step does not match it leaves alone.
const RESPELL = [
  ['our_or', [...both(OUR, 'our', 'or', '(?!ous|if|i[sz]|i?a[rt]|i?al|i?an|ious)'), swap(`${OLD_OUR}or(?=s?$)`, 'our')]],
  ['ise_ize', [...both('(?<=..[^aeiou]i)', 's', 'z', IZE_ENDING), ...both('(?<=(?:an|par)aly)', 's', 'z', '(?=(?:e[dr]?|ers|ing)$)')]],
  ['re_er', both(RE, 're', 'er', '(?=[sd]?$)')],
  ['ction_xion', both('(?<=(?:conn|refl|infl|defl)e)', 'ct', 'x', '(?=ions?$)')],
  ['ence_ense', both(NCE, 'c', 's', '(?=es?$)')],
  ['dgement', [swap('(?<=dg)e(?=ments?$)', ''), swap('(?<=dg)(?=ments?$)', 'e')]],
  ['double_l', [
    swap(`${DOUBLE_L}l${L_ENDING}`, ''), swap(`${DOUBLE_L}${L_ENDING}`, 'l'),
    swap('(?<=^(?:un)?(?:ski|wi|fulfi|insta|enro)l)l(?=ful|ments?$)', ''), swap('(?<=^(?:un)?(?:ski|wi|fulfi|insta|enro)l)(?=ful|ments?$)', 'l'),
    swap('(?<=(?:fu|du)l)l(?=ness$)', ''), swap('(?<=(?:fu|du)l)(?=ness$)', 'l'), swap('^wooll(?=en)', 'wool'), swap('^wool(?=en)', 'wooll'),
  ]],
  ['ae_e', AE.flatMap(([long, short]) => [swap(`^${long}`, short), swap(`^${short}`, long)])],
  ['en_in', both('^', 'e', 'i', EN)],
  ['able_eable', [swap(`${ABLE}(?=able$)`, 'e'), swap(`${ABLE}e(?=able$)`, '')]],
  ['c_ck', [swap('(?<=[aeiouy][a-z]*[aio])c(?=s?$)', 'ck')]],
];

// Single words, the modern one first; `=` goes both ways, `?` marks an old form that is a word of its own too,
// or that mostly finds the end of a word divided at a line break: testi-mony, in-genious, es-sence.
// Each old form was found in two or more texts of 1700-1900, or is the other country's spelling.
const PAIRS = `
ancient antient|clothes cloaths|cloth cloath|clothing cloathing|duchess dutchess|duchy dutchy|cheer chear|cheerful chearful|cheerfulness chearfulness|increase encrease
chase chace|desert desart|farewell farewel|economy oeconomy|economical oeconomical|control controul|echo eccho|inconvenience inconveniency|convenience conveniency|falsehood falshood
wagon = waggon|wagoner = waggoner|awful aweful|sovereign soveraign|sovereignty soveraignty|hero heroe|dependence dependance|dependence ? dependency|independence independance
subsistence subsistance|crowd croud|sense ? sence|niece neice|awkward aukward|virtue vertue|virtuous vertuous|negotiation negociation|sentinel centinel|knowledge knowlege|risk risque
packet pacquet|household houshold|battle battel|extreme extream|jail = gaol|jailer = gaoler|laureate laureat|spite spight|celestial coelestial|rhyme rhime|cabin cabbin|frenzy phrenzy
villainy villany|profane prophane|ecstasy extasy|ecstasy extacy|ecstasy ecstacy|gulf gulph|steadfast stedfast|traitor traytor|tailor ? taylor|fixed fixt|mixed mixt|relic relique|relic relick
screen skreen|achievement atchievement|bachelor batchelor|contemporary cotemporary|plaster plaister|linen linnen|irresistible irresistable|smoke smoak|sofa sopha|idiot ideot|basin bason
indispensable indispensible|accessory accessary|paltry paultry|satirical satyrical|satire ? satyr|cobbler cobler|traffic traffick|persuasion perswasion|cuckoo cuckow|woeful woful
dissension dissention|wholesome wholsome|ethereal aetherial|liar lyar|trial tryal|satin sattin|phenomenon phaenomenon|friar frier|periwig perriwig|primeval primaeval|tiger tyger
chemist chymist|chemistry chymistry|chemical chymical|biscuit bisket|chestnut chesnut|era aera|skeptic = sceptic|skeptical = sceptical|skepticism = scepticism|gypsy = gipsy
veranda verandah|trousers trowsers|pygmy = pigmy|conjurer = conjuror|carcass = carcase|show shew|complete compleat|choir ? quire|gray = grey|plow = plough|mold = mould|check ? cheque
cheque ? check|jewelry = jewellery|sulfur = sulphur|mustache = moustache|program = programme|catalog = catalogue|dialog = dialogue|gauge ? gage|ax = axe|draft ? draught|draught ? draft|cozy = cosy
pajamas = pyjamas|tire ? tyre|tyre ? tire|curb ? kerb|kerb ? curb|storey ? story|esthetic = aesthetic
encyclopedia = encyclopaedia|encyclopedia cyclopaedia|encyclopaedia cyclopaedia|ether aether|demon daemon|hyena = hyaena
maneuver = manoeuvre|diarrhea = diarrhoea|ankle ancle|cannon ? canon|entrails intrails|excellence ? excellency
innocence innocency|Switzerland Swisserland|Portuguese Portugueze|Eskimo = Esquimaux|Shakespeare Shakspeare|Shakespeare Shakespear|Turkey Turky|Hamburg Hamburgh|Petersburg Petersburgh
Mohammedan Mahometan|Mohammed Mahomet|Muslim Mussulman|Hindu = Hindoo|Peking Pekin|Tatar = Tartar|Quran = Koran|Egypt Aegypt|Egyptian Aegyptian|crystal chrystal|cider cyder|cipher cypher
siren syren|style ? stile|visitor visiter|burden burthen|burdensome burthensome|murder murther|murderer murtherer|height heighth|mackerel mackrel|surgeon chirurgeon|surgery chirurgery|surgical chirurgical|practice ? practise
dependent = dependant|descendant descendent|medalist = medallist|peddler = pedlar|czar = tsar|ruble = rouble|specialty = speciality|sheik = sheikh|omelet = omelette|whiskey = whisky|mollusk = mollusc
licorice = liquorice|naught = nought|plowman = ploughman|plowshare = ploughshare|preterit = preterite|tranquility = tranquillity|dike = dyke|sulfate = sulphate|sulfide = sulphide|sulfuric = sulphuric
draftsman = draughtsman|metre ? meter|meter ? metre|aluminum = aluminium|brier = briar|Scottish Scotish|shore shoar|easy easie|uneasy uneasie|melancholy melancholly|mere meer|landscape landskip|money ? mony|musket musquet|fancy fansy
ambassador embassador|independent independant|cloister cloyster|group ? groupe|piece peice|pigeon pidgeon|vulture vultur|decrepit decrepid|humorous humourous|scissors scissars|valley vally
unwieldy unweildy|ecstasy extasie|genius ? genious|chisel chissel|complexion complection|awkwardness aukwardness|surname sirname|wondrous wonderous|atonement attonement|subtlety subtilty|loath loth|strait ? streight|straight ? streight
fagot = faggot|cesium = caesium|distention = distension
`.split(/[|\n]/).filter(Boolean).map((line) => {
  const [modern, ...rest] = line.toLowerCase().split(' ');
  return { modern, old: rest.at(-1), mark: rest.length > 1 ? rest[0] : '' };
});

const table = { respell: new Map(), change: new Map() };
for (const { modern, old, mark } of PAIRS) {
  const add = (from, to) => {
    const map = table[mark === '?' ? 'change' : 'respell'];
    const [ones, others] = [englishPlurals(from), englishPlurals(to)];
    for (const [f, ts] of [[from, [to]], ...ones.map((p) => [p, others])]) map.set(f, [...(map.get(f) ?? []), ...ts]);
  };
  add(modern, old);
  if (mark === '=') add(old, modern);
}

// Only where oe is one sound: not heroes, shoe, poem.
const OE = /^oe|(?<=^(?:c|f|ph|p|am|hom|cr|b|an|ph))oe(?=[a-z]*[a-z]{2})(?!m|t(?:s?$|r|i[ck])|s$|rc)|(?<=rrh)oe|(?<=man)oe(?=u)/g;
/** With ae and oe as the one letter that the press set, which full text keeps apart. */
export const englishLigature = (w) => w.replace(/ae/g, 'æ').replace(OE, 'œ');

/**
 * Spellings of a lower-case `word` and its plurals, one entry per rule with all the endings.
 * @returns {{forms: string[], rules: string[], group: 'respell'|'change'}[]}
 */
export function englishSpellings(word) {
  const seen = new Set([word]);
  const entries = [];
  const add = (rule, forms, group = 'respell') => {
    const fresh = [...new Set(forms)].filter((f) => !seen.has(f));
    fresh.forEach((f) => seen.add(f));
    if (fresh.length) entries.push({ forms: fresh, rules: [rule], group });
  };
  const base = [word, ...englishPlurals(word)];
  add('plural', base);
  for (const [rule, steps] of RESPELL) add(rule, base.flatMap((f) => steps.map((step) => step(f))));
  add('same_word', base.flatMap((f) => table.respell.get(f) ?? []));
  add('ligature', [...seen].map(englishLigature));
  add('maybe_same_word', base.flatMap((f) => table.change.get(f) ?? []), 'change');
  return entries;
}
