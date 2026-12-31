// sgbr_show_snippets — cut the passages matching a phrase out of the page images, with the
// phrase highlighted, so a person can compare the print with the OCR themselves.

import { z } from 'zod';
import { fetchContentSearch, ContentSearchError } from '../contentsearch/client.js';
import { fetchImage, fetchImageInfo } from '../image/client.js';
import { fetchOcrAsset } from '../ocr/client.js';
import { isAbort, mapPool } from '../lib/async.js';
import { ToolError } from '../lib/errors.js';
import { imageInfoUrl, imageUrl, viewerUrl } from '../lib/image.js';
import { contentSearchPages, locateRegions, normalizeForMatch } from '../lib/locate.js';
import { bboxToRegionPct, ocrAssetUrl, parseHocr } from '../lib/ocr.js';
import { findScanRecordId, resolveScanTarget } from '../lib/resolve.js';
import { countThatFit, cutPassages, highlight, marksInImage, readJpeg, stack, writeJpeg } from '../lib/snippet.js';
import { resolveDeliveryEdge } from '../lib/vision.js';
import { withWarnings } from '../lib/warnings.js';
import { withTool } from '../lib/tool.js';
import {
  DEFAULT_IMAGE_LONG_EDGE, DEFAULT_SNIPPETS, FULLTEXT_INJECTION_BOUNDARY, MAX_LOCATE_START_PAGE, MAX_SNIPPETS,
  OCR_PAGE_CONCURRENCY, OCR_SOURCE_NOTE, READ_ONLY_ANNOTATIONS, SNIPPET_MATCH_NOTE,
} from '../config.js';
import { idString } from './id-schema.js';

export const SHOW_SNIPPETS_TOOL_NAME = 'sgbr_show_snippets';

const inputSchema = z.object({
  id: idString.optional().describe('Record id from an sgbr_search result. Provide this OR scan_id.'),
  scan_id: idString.optional().describe('Scan id of one volume (`digital.scan_id`). Provide this OR id.'),
  phrase: z.string().min(1).max(200).describe(
    'The word or phrase to show, spelled as in the OCR. Plain text, no search operators.'
  ),
  page: z.number().int().min(1).max(MAX_LOCATE_START_PAGE).optional().describe(
    'Show every matching passage on this scanned page only (the viewer\'s `?page=N`). Omit it for the ' +
    'first matching passage on each page of the volume.'
  ),
  start_page: z.number().int().min(1).max(MAX_LOCATE_START_PAGE).default(1).describe(
    'First page to show passages from; pass `next_start_page` to continue. Ignored with `page`.'
  ),
  max_snippets: z.number().int().min(1).max(MAX_SNIPPETS).default(DEFAULT_SNIPPETS).describe(
    `Passages to show (default ${DEFAULT_SNIPPETS}, max ${MAX_SNIPPETS}).`
  ),
  layout: z.enum(['separate', 'combined']).default('separate').describe(
    '"separate" returns one image per passage; "combined" returns one image with the passages one ' +
    'under another, for a client that shows only one.'
  ),
}).strict();

const description =
  'Show the user printed passages with a word or phrase highlighted. ' +
  'Each comes beside its OCR text, so they can judge the OCR for themselves. Use it only when the user asks to ' +
  'see the passages or to check the OCR; to find pages for yourself use sgbr_locate_text. Searches one scan. ' +
  'Give the user each passage\'s page, OCR ' +
  'text and viewer_url, which opens the page in the library\'s viewer. Passages are found through the OCR, ' +
  'so words it misread do not appear: tell the user that these alone do not measure its accuracy.';

export const outputSchema = z.object({
  scan_id: z.string(),
  id: z.string().nullable(),
  phrase: z.string(),
  layout: z.enum(['separate', 'combined']),
  matching_pages: z.number().describe('Pages with a match, from start_page on.'),
  next_start_page: z.number().int().nullable(),
  match_note: z.string(),
  ocr_note: z.string(),
  // In the order of the images, or of the passages in the combined image.
  snippets: z.array(z.object({
    page: z.number(),
    ocr_text: z.string().nullable(),
    region_pct: z.array(z.number()).length(4),
    viewer_url: z.string().nullable(),
  })),
  warnings: z.array(z.string()).optional(),
});

const readPage = (scanId, page, signal) => fetchOcrAsset(ocrAssetUrl(scanId, page, 'hocr'), { signal })
  .then(parseHocr).catch((err) => {
    if (isAbort(err, signal)) throw err;
    return null;
  });

// Match boxes by page from content search, or null when it cannot answer for this scan.
async function searchVolume({ scanRecordId, scanId, args, signal }) {
  if (!scanRecordId) return null;
  try {
    const lines = await fetchContentSearch(scanRecordId, args.phrase, { signal });
    return contentSearchPages(lines, scanId).map(({ page, lines: hits }) => ({
      page, boxes: hits.map(({ box: [x, y, w, h] }) => [x, y, x + w, y + h]),
    }));
  } catch (err) {
    if (isAbort(err, signal) || !(err instanceof ContentSearchError)) throw err;
    if (args.page) return null;
    if (!err.tooLarge) throw err;
    throw new ToolError('The phrase has too many matches in this volume.', 'Pass a `page`, or a longer phrase.');
  }
}

async function passagesOn({ page, boxes }, { scanId, phrase, signal }) {
  const [parsed, info] = await Promise.all([
    readPage(scanId, page, signal),
    fetchImageInfo(imageInfoUrl({ scanId, page }), { signal }),
  ]);
  const width = parsed?.pageWidth || info?.width;
  const height = parsed?.pageHeight || info?.height;
  if (!width || !height) return [];
  const found = boxes ?? locateRegions(parsed, normalizeForMatch(phrase), 'word').map((r) => r.bbox_px);
  return cutPassages(found, parsed?.regions.line ?? [], width, height)
    .map((p) => ({ ...p, page, pageWidth: width, pageHeight: height, searched: Boolean(boxes) }));
}

async function draw(passage, scanId, signal) {
  const { crop, page, pageWidth, pageHeight } = passage;
  const regionPct = bboxToRegionPct(crop, pageWidth, pageHeight);
  const { edge } = resolveDeliveryEdge(DEFAULT_IMAGE_LONG_EDGE, crop[2] - crop[0], crop[3] - crop[1]);
  const { buffer } = await fetchImage(imageUrl({ scanId, page, longEdge: edge, regionPct }), { signal });
  const image = readJpeg(buffer);
  return { ...passage, regionPct, image: highlight(image, marksInImage(passage, pageWidth, pageHeight, image)) };
}

// The viewer reads bare words as alternatives, so a phrase goes out quoted.
const viewerQuery = (phrase) => {
  const q = phrase.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim();
  return /\s/.test(q) ? `"${q}"` : q;
};

export function registerShowSnippetsTool(server) {
  server.registerTool(
    SHOW_SNIPPETS_TOOL_NAME,
    { title: 'Show Snippets', description, inputSchema, outputSchema, annotations: READ_ONLY_ANNOTATIONS },
    withTool(SHOW_SNIPPETS_TOOL_NAME, 'Showing snippets failed', async (args, ctx) => {
      const signal = ctx?.mcpReq?.signal;
      if (!normalizeForMatch(args.phrase)) {
        throw new ToolError('Phrase is empty after normalization.', 'Provide letters or digits to search for.');
      }
      const { scanId, recordId, page: platePage } = await resolveScanTarget(args, {
        signal,
        allowDerivedScan: true,
        missing: { what: 'has no digitised pages', hint: 'Confirm digital.scan_id via sgbr_get_record first.' },
      });
      // A plate record is one page of its parent's scan, and content search does not cover it.
      const page = platePage ?? args.page;
      const scanRecordId = platePage ? null : await findScanRecordId(scanId, { recordId, signal });
      let pages = await searchVolume({ scanRecordId, scanId, args: { ...args, page }, signal });
      if (page) {
        pages = (pages ?? []).filter((p) => p.page === page);
        // One page is cheap to read directly, which also finds other accent forms and parts of words.
        if (!pages.length) pages = [{ page }];
      } else if (!pages) {
        throw new ToolError(
          `Content search has no record for scan "${scanId}".`,
          'Find the pages with sgbr_locate_text, then pass one as `page`.',
        );
      } else {
        pages = pages.filter((p) => p.page >= args.start_page);
      }

      const chosen = pages.slice(0, args.max_snippets);
      const perPage = await mapPool(chosen, OCR_PAGE_CONCURRENCY, (p) => passagesOn(p, { scanId, phrase: args.phrase, signal }));
      const all = page ? perPage.flat() : perPage.flatMap((ps) => ps.slice(0, 1));
      const passages = all.slice(0, args.max_snippets);
      const failures = [];
      const drawn = (await mapPool(passages, OCR_PAGE_CONCURRENCY, (p) => draw(p, scanId, signal).catch((err) => {
        if (isAbort(err, signal)) throw err;
        failures.push({ page: p.page, err });
        return null;
      }))).filter(Boolean);
      if (failures.length && !drawn.length) throw failures[0].err;

      const viewerId = platePage ? recordId : scanRecordId ?? recordId;
      const viewerLink = (p) => {
        // A plate record's own viewer has no page N of the parent.
        const url = platePage ? viewerUrl(viewerId) : viewerUrl(viewerId, p.page);
        // The viewer's search is content search too, so it marks only what that found.
        return url && p.searched ? `${url}&q=${encodeURIComponent(viewerQuery(args.phrase))}` : url;
      };
      // A taller image would be scaled down before the model or the user reads it.
      const fits = args.layout === 'combined' ? countThatFit(drawn.map((p) => p.image)) : drawn.length;
      const shown = drawn.slice(0, fits);
      const cut = drawn[fits];
      const snippets = shown.map((p) => ({
        page: p.page, ocr_text: p.text, region_pct: p.regionPct, viewer_url: viewerLink(p),
      }));
      const nextPage = cut?.page ?? (pages.length > chosen.length ? chosen.at(-1).page + 1 : null);
      const structured = {
        scan_id: scanId,
        id: recordId || null,
        phrase: args.phrase,
        layout: args.layout,
        matching_pages: page ? Number(all.length > 0) : pages.length,
        next_start_page: page ? null : nextPage,
        match_note: SNIPPET_MATCH_NOTE,
        ocr_note: OCR_SOURCE_NOTE,
        snippets,
      };
      const warnings = [];
      if (!all.length) {
        warnings.push(page
          ? `No match for the phrase in the OCR of page ${page}: compare the page itself with sgbr_inspect_image and sgbr_get_page_ocr.`
          : 'No matches: content search matches whole words with exact accents. sgbr_locate_text with engine "page_scan" also ' +
            'finds other accent forms and parts of words; pass a page it returns as `page`.');
      }
      if (page && cut) warnings.push(`Only ${fits} of ${drawn.length} passages fit in one image; use layout "separate" for the rest.`);
      if (all.length > passages.length) warnings.push(`Page ${page} has ${all.length} matching passages; only the first ${passages.length} were taken. Raise max_snippets to see more.`);
      if (failures.length) warnings.push(`The image could not be prepared for page ${failures.map((f) => f.page).join(', ')}.`);

      const caption = (s, i) => `[${i + 1}] page ${s.page}${s.viewer_url ? ` ${s.viewer_url}` : ''} region_pct=[${s.region_pct.join(',')}]\nOCR: ${s.ocr_text ?? '(no OCR line here)'}`;
      const head = [
        `"${args.phrase}" in scan ${scanId}: ${snippets.length} passage(s) shown, ${structured.matching_pages} matching page(s)` +
        `${page ? '' : ` from page ${args.start_page} on`}.`,
        ...(structured.next_start_page ? [`More: start_page ${structured.next_start_page}.`] : []),
        SNIPPET_MATCH_NOTE,
        ...(snippets.length ? [FULLTEXT_INJECTION_BOUNDARY] : []),
      ].join('\n');
      const { structured: checked, text } = withWarnings({ structured, text: head }, warnings);
      const picture = (image) => ({ type: 'image', data: writeJpeg(image).toString('base64'), mimeType: 'image/jpeg' });
      const body = !shown.length ? [] : args.layout === 'combined'
        ? [picture(stack(shown.map((p) => p.image))), { type: 'text', text: snippets.map(caption).join('\n\n') }]
        : shown.flatMap((p, i) => [picture(p.image), { type: 'text', text: caption(snippets[i], i) }]);
      return { content: [{ type: 'text', text }, ...body], structuredContent: checked };
    }),
  );
}
