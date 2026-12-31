// sgbr_show_snippets: which part of the page is cut, and where the highlight lands.
//
// How it could fail:
//   - the highlight sits beside the word, because the delivered image was scaled or the
//     URL's rounded percentages moved the cut;
//   - two matches in one passage give two near-identical images, or one goes unmarked;
//   - a passage takes in the neighbouring column, or loses the lines around the match;
//   - a crop runs past the page edge, or is too small to read;
//   - a page with no hOCR line for the match yields no passage;
//   - the text leaves out a line the picture shows;
//   - the text shows spacing the OCR does not have, or loses a line's own letters for it;
//   - a sample is passed off as every match;
//   - a page's further passages are left out without a word;
//   - the viewer link carries a search that finds nothing there;
//   - a page that could not be read is reported as holding no match;
//   - a `page` given with a plate's id is ignored;
//   - a failed image is reported as a shown passage.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { cutPassages, highlight, marksInImage, readJpeg, withPageSpacing, writeJpeg } from '../src/lib/snippet.js';
import { registerShowSnippetsTool } from '../src/tools/show_snippets.js';
import { clearGraphqlCache } from '../src/graphql/client.js';
import { makeRouter, installFetchStub, record } from './stub-backend.js';
import { captureHandler, KNOWN_SCAN, LIVE } from './helpers.js';

const PAGE = [1000, 2000];
const line = (text, ...bbox_px) => ({ type: 'line', text, bbox_px });
const LINES = [
  line('one', 100, 100, 480, 140), line('two', 100, 160, 480, 200), line('three', 100, 220, 480, 260), line('four', 100, 280, 480, 320),
  line('other column', 520, 160, 900, 200),
];
const white = (width, height) => ({ width, height, data: new Uint8Array(width * height * 4).fill(255) });
const blue = (image, x, y) => image.data[(y * image.width + x) * 4 + 2];

test('a passage is the matching line with one line either side, in its own column', () => {
  const [p, ...rest] = cutPassages([[200, 162, 260, 198]], LINES, ...PAGE);
  assert.equal(rest.length, 0);
  assert.equal(p.text, 'one\ntwo\nthree');
  assert.ok(p.crop[0] <= 100 && p.crop[1] <= 100 && p.crop[2] >= 480 && p.crop[3] >= 260, `crop ${p.crop}`);
  assert.ok(p.crop[2] < 520 && p.crop[3] < 280, `crop ${p.crop} reaches into other text`);
});

test('a short line between two others is in the text, as it is in the picture', () => {
  const lines = [line('full line', 100, 100, 480, 144), line('end.', 100, 160, 140, 204), line('Indented', 160, 220, 480, 264)];
  assert.equal(cutPassages([[200, 222, 260, 258]], lines, ...PAGE)[0].text, 'full line\nend.\nIndented');
});

test('lines take the page text\'s spacing, each repeated line its own, and never other letters', () => {
  const texts = (page, ...lines) => withPageSpacing(lines.map((t) => line(t, 0, 0, 1, 1)), page).map((l) => l.text);
  assert.deepEqual(texts('graben, und\nBläsi-Quartier', 'graben , und', 'Bläsi - Quartier'), ['graben, und', 'Bläsi-Quartier']);
  assert.deepEqual(texts('J. D. . .\nJ. D...', 'J . D ...', 'J . D ...'), ['J. D. . .', 'J. D...']);
  assert.deepEqual(texts('Brücke.', 'Brucke .', 'Brücke .', 'Brücke .'), ['Brucke .', 'Brücke.', 'Brücke .']);
  assert.deepEqual(texts('', 'Brücke .'), ['Brücke .']);
});

test('a lone word in a table cell is cut with its surroundings', () => {
  const [p] = cutPassages([[400, 100, 480, 140]], [line('cell', 400, 100, 480, 140)], ...PAGE);
  assert.ok(p.crop[2] - p.crop[0] >= 400, `crop ${p.crop}`);
});

test('matches in one passage share it, and both are marked', () => {
  const boxes = [[300, 222, 360, 258], [200, 162, 260, 198]];
  const passages = cutPassages(boxes, LINES, ...PAGE);
  assert.equal(passages.length, 1);
  assert.deepEqual(new Set(passages[0].marks), new Set(boxes));
});

test('a match with no OCR line still gives a passage, inside the page', () => {
  const [p] = cutPassages([[0, 0, 60, 40]], [], ...PAGE);
  assert.equal(p.text, null);
  assert.deepEqual(p.crop.slice(0, 2), [0, 0]);
  assert.ok(p.crop[2] > 60 && p.crop[3] > 40);
});

test('the marks follow the delivered size of the image', () => {
  const passage = { crop: [100, 200, 500, 300], marks: [[200, 220, 300, 260]] };
  assert.deepEqual(marksInImage(passage, ...PAGE, { width: 400, height: 100 })[0].map(Math.round), [100, 20, 200, 60]);
  assert.deepEqual(marksInImage(passage, ...PAGE, { width: 200, height: 50 })[0].map(Math.round), [50, 10, 100, 30]);
});

test('the highlight tints the box and leaves the rest', () => {
  const image = readJpeg(writeJpeg(highlight(white(200, 60), [[50, 20, 100, 40]])));
  assert.ok(blue(image, 75, 30) < 120, 'inside the box is yellow');
  assert.ok(blue(image, 150, 30) > 240 && blue(image, 75, 5) > 240, 'outside stays white');
});

test('a box past the image edge does not wrap onto the next row', () => {
  const image = highlight(white(100, 40), [[90, 10, 140, 20]]);
  assert.equal(blue(image, 2, 15), 255);
});

// ── the tool ─────────────────────────────────────────────────────────────────

const showSnippets = captureHandler(registerShowSnippetsTool);
let stub = null;
afterEach(() => { stub?.restore(); stub = null; clearGraphqlCache(); });

let next = 0;
const HOCR = `<div class='ocr_page' title='bbox 0 0 1000 2000'><div class='ocrx_block' title='bbox 100 100 900 140'>
<span class='ocr_line' title='bbox 100 100 900 140'><span class='ocrx_word' title='bbox 200 100 300 140;x_wconf 90'>Zürich</span></span></div></div>`;
// `also`: pages with a second match, far below the first.
function volume({ pages, images = pages, matches = 1, also = [], unread = [] }) {
  const scan = `UBBS-0077${String(next++).padStart(4, '0')}`;
  const id = `id991000000000007701_${scan}`;
  const hits = [...pages.flatMap((p) => Array.from({ length: matches }, (_, i) => [p, 100 + i * 160])), ...also.map((p) => [p, 1500])];
  const resources = hits.map(([p, y]) => ({
    on: `https://host/media/gbooks/${scan.toLowerCase()}_${String(p).padStart(8, '0')}.jp2/iiif/v3/canvas#xywh=200,${y},100,40`,
    resource: { chars: '<em>Zürich</em>' },
  }));
  stub = installFetchStub(makeRouter({
    graphql: { Get: { get: record(id, { sgbrScannedDigIds: [scan] }) } },
    search: { [id]: resources.length ? { resources } : null },
    ocr: Object.fromEntries([1, 2, 3].filter((p) => !unread.includes(p)).map((p) => [`hocr:${p}`, HOCR])),
    image: Object.fromEntries(images.map((p) => [`page:${p}`, writeJpeg(white(832, 72))])),
  }));
  return id;
}
const call = (args) => showSnippets({ phrase: 'Zürich', start_page: 1, max_snippets: 5, ...args }, { mcpReq: {} });
const pictures = (res) => res.content.filter((c) => c.type === 'image');

test('each passage has an image of its own', async () => {
  assert.equal(pictures(await call({ id: volume({ pages: [1, 2] }) })).length, 2);
});

test('a page with further passages says so in both channels, and gives them on request', async () => {
  const id = volume({ pages: [1, 2], also: [2] });
  const res = await call({ id });
  assert.deepEqual(res.structuredContent.snippets.map((s) => [s.page, s.more_on_page]), [[1, undefined], [2, 1]]);
  assert.match(res.content.at(-1).text, /1 more passage.*page 2\b/);
  const { snippets } = (await call({ id, page: 2 })).structuredContent;
  assert.deepEqual(snippets.map((s) => [s.page, s.more_on_page]), [[2, undefined], [2, undefined]]);
});

test('the viewer link carries the phrase, so the page opens with it marked', async () => {
  const res = await call({ id: volume({ pages: [2] }) });
  assert.match(res.structuredContent.snippets[0].viewer_url, /\?page=2&q=%22Z%C3%BCrich%22$/);
});

test('a page content search has no hit on is read directly, in any accent form', async () => {
  const res = await call({ id: volume({ pages: [], images: [3] }), phrase: 'Zurich', page: 3 });
  assert.equal(res.structuredContent.snippets[0]?.page, 3);
  assert.equal(pictures(res).length, 1);
  assert.doesNotMatch(res.structuredContent.snippets[0].viewer_url, /q=/, 'the viewer would find nothing for this spelling');
});

test('a phrase with no match gives no image and says so', async () => {
  const res = await call({ id: volume({ pages: [] }) });
  assert.equal(res.isError, undefined);
  assert.equal(pictures(res).length, 0);
  assert.equal(res.structuredContent.warnings.length, 1);
});

test('a passage whose image fails is left out and named', async () => {
  const res = await call({ id: volume({ pages: [1, 2], images: [2] }) });
  assert.deepEqual(res.structuredContent.snippets.map((s) => s.page), [2]);
  assert.equal(pictures(res).length, 1);
  assert.match(res.structuredContent.warnings.join(), /page 1\b/);
});

test('a page whose OCR cannot be read is an error, not a page without a match', async () => {
  const res = await call({ id: volume({ pages: [], unread: [3] }), page: 3 });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /no OCR for page 3/);
});

test('a matching page whose OCR cannot be read is named beside the passages of the others', async () => {
  const res = await call({ id: volume({ pages: [1, 2], unread: [1] }) });
  assert.deepEqual(res.structuredContent.snippets.map((s) => s.page), [2]);
  assert.match(res.structuredContent.warnings.join(), /page 1 could not be read/);
});

test('a start_page past the last match says where that is', async () => {
  const res = await call({ id: volume({ pages: [1, 2] }), start_page: 3 });
  assert.match(res.structuredContent.warnings.join(), /last matching page is 2\b/);
});

test('raising max_snippets is advised only below its maximum', async () => {
  const id = volume({ pages: [1], matches: 11 });
  const advice = async (max_snippets) => (await call({ id, page: 1, max_snippets })).structuredContent.warnings.join();
  assert.match(await advice(9), /11 matching passages.*Raise max_snippets/);
  assert.doesNotMatch(await advice(10), /Raise max_snippets/);
});

test('an explicit page wins over the page of a plate id, and is not credited to the plate', async () => {
  const scan = 'UBBS-00779999';
  const plate = `${scan}_00000003`;
  const router = makeRouter({
    graphql: {
      Get: { get: record(plate, { sgbrObjectType: ['Falttafel'], sgbrScannedDigIds: [scan] }) },
      Search: { search: { totalCount: 0, results: [] } },
    },
    ocr: Object.fromEntries([2, 3].map((p) => [`hocr:${p}`, HOCR])),
    image: Object.fromEntries([2, 3].map((p) => [`page:${p}`, writeJpeg(white(832, 72))])),
  });
  stub = installFetchStub(router);
  const own = (await call({ id: plate })).structuredContent;
  assert.deepEqual([own.id, own.snippets[0].page], [plate, 3]);
  const other = (await call({ id: plate, page: 2 })).structuredContent;
  assert.deepEqual([other.id, other.snippets[0].page, other.snippets[0].viewer_url], [null, 2, null]);
});

test('a sample names how many pages match and the limit of a call', async () => {
  const res = await call({ id: volume({ pages: [1, 2, 3] }), max_snippets: 2 });
  assert.match(res.structuredContent.warnings.join(), /2 of 3 matching pages.*at most 10/);
});

test('live: a real passage comes with its picture, its text and a link that marks it', { skip: !LIVE }, async () => {
  const res = await call({ scan_id: KNOWN_SCAN, phrase: 'Bläsi-Quartier', max_snippets: 1 });
  assert.equal(res.isError, undefined, res.content[0].text);
  const [s] = res.structuredContent.snippets;
  assert.match(s.ocr_text, /Bläsi-Quartier/);
  assert.match(s.viewer_url, new RegExp(`${KNOWN_SCAN}\\?page=${s.page}&q=%22`));
  const image = readJpeg(Buffer.from(pictures(res)[0].data, 'base64'));
  // The marker leaves blue far below red, which the paper of this scan never does.
  let marked = 0;
  for (let i = 0; i < image.data.length; i += 4) if (image.data[i] > 180 && image.data[i + 2] < image.data[i] * 0.4) marked++;
  const share = marked / (image.width * image.height);
  assert.ok(share > 0.005 && share < 0.2, `${share} of the picture is marked`);
});
