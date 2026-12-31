// The pure half of sgbr_show_snippets: which part of a page to cut out around a match,
// and drawing the highlight into the pixels. Drawn here because neither the mediaserver
// nor a chat client can mark a word in a picture.

import { decodeJpeg, encodeJpeg } from '@jimp/jpeg-js';
import { bboxToRegionPct } from './ocr.js';
import { fitsVisionBudget } from './vision.js';
import { SNIPPET_DECODE_MAX_MB, SNIPPET_JPEG_QUALITY } from '../config.js';

const height = (b) => b[3] - b[1];
const overlap = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0);
const union = (boxes) => [
  Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])),
  Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3])),
];
const contains = (outer, inner) => inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];

// The line holding `box`: the one sharing most of its height, among those it lies across.
function lineOf(lines, box) {
  let best = null;
  let most = height(box) / 2;
  for (const line of lines) {
    const shared = overlap(line.bbox_px[1], line.bbox_px[3], box[1], box[3]);
    if (shared >= most && overlap(line.bbox_px[0], line.bbox_px[2], box[0], box[2]) > 0) {
      best = line;
      most = shared;
    }
  }
  return best;
}

// The nearest line above (dir -1) or below (dir 1) in the same column.
function neighbour(lines, line, dir) {
  const [x0, y0, x1, y1] = line.bbox_px;
  const mid = (b) => (b[1] + b[3]) / 2;
  const near = lines.filter(({ bbox_px: b }) => {
    const step = (mid(b) - mid(line.bbox_px)) * dir;
    return step > (y1 - y0) / 2 && step < (y1 - y0) * 3
      && overlap(b[0], b[2], x0, x1) > Math.min(b[2] - b[0], x1 - x0) / 2;
  });
  return near.sort((a, b) => (mid(a.bbox_px) - mid(b.bbox_px)) * dir)[0] ?? null;
}

/**
 * A page's match boxes as passages, top to bottom: the line with the match plus one line
 * either side, as { crop, marks, text }, all boxes in page pixels. Matches that fall inside
 * a passage already cut are marked there and get none of their own. `text` is those lines'
 * OCR, or null where the page has no line for the match.
 */
export function cutPassages(boxes, lines, pageWidth, pageHeight) {
  const passages = [];
  for (const box of [...boxes].sort((a, b) => a[1] - b[1] || a[0] - b[0])) {
    const home = passages.find((p) => contains(p.crop, box));
    if (home) {
      home.marks.push(box);
      continue;
    }
    const line = lineOf(lines, box);
    const shown = line ? [neighbour(lines, line, -1), line, neighbour(lines, line, 1)].filter(Boolean) : [];
    const h = height(box);
    const [x0, y0, x1, y1] = shown.length
      ? union([box, ...shown.map((l) => l.bbox_px)])
      : [box[0] - 12 * h, box[1] - 1.5 * h, box[2] + 12 * h, box[3] + 1.5 * h];
    const pad = h * 0.4;
    // A table cell alone is too small to read and shows no context.
    const widen = Math.max(0, h * 10 - (x1 - x0)) / 2;
    passages.push({
      crop: [
        Math.max(0, Math.floor(x0 - pad - widen)), Math.max(0, Math.floor(y0 - pad)),
        Math.min(pageWidth, Math.ceil(x1 + pad + widen)), Math.min(pageHeight, Math.ceil(y1 + pad)),
      ],
      marks: [box],
      text: shown.length ? shown.map((l) => l.text).join('\n') : null,
    });
  }
  return passages;
}

/** The marks in the delivered image's pixels, whatever size the server cut and scaled it to. */
export function marksInImage({ crop, marks }, pageWidth, pageHeight, image) {
  // The URL carries rounded percentages, so the cut starts where those say, not at `crop`.
  const [px, py, pw, ph] = bboxToRegionPct(crop, pageWidth, pageHeight);
  const [x, y] = [(px / 100) * pageWidth, (py / 100) * pageHeight];
  const sx = image.width / ((pw / 100) * pageWidth);
  const sy = image.height / ((ph / 100) * pageHeight);
  return marks.map((m) => [(m[0] - x) * sx, (m[1] - y) * sy, (m[2] - x) * sx, (m[3] - y) * sy]);
}

export const readJpeg = (buffer) => decodeJpeg(buffer, { maxMemoryUsageInMB: SNIPPET_DECODE_MAX_MB });
export const writeJpeg = (image) => Buffer.from(encodeJpeg(image, { quality: SNIPPET_JPEG_QUALITY }));

/** Tint the boxes yellow in place, as a marker pen would: the ink stays dark. */
export function highlight(image, boxes) {
  const { width, height: rows, data } = image;
  for (const box of boxes) {
    const pad = Math.max(2, height(box) * 0.08);
    const x1 = Math.min(width, Math.ceil(box[2] + pad));
    const y1 = Math.min(rows, Math.ceil(box[3] + pad));
    for (let y = Math.max(0, Math.floor(box[1] - pad)); y < y1; y++) {
      for (let x = Math.max(0, Math.floor(box[0] - pad)); x < x1; x++) {
        const i = (y * width + x) * 4;
        data[i + 1] = data[i + 1] * 0.88;
        data[i + 2] = data[i + 2] * 0.3;
      }
    }
  }
  return image;
}

const GAP = 24;
const stackedSize = (images) => [
  Math.max(...images.map((i) => i.width)), images.reduce((n, i) => n + i.height, GAP * (images.length - 1)),
];

/** How many of the images, at least one, a stack can hold and still arrive at full size. */
export function countThatFit(images) {
  let n = Math.min(1, images.length);
  while (n < images.length && fitsVisionBudget(...stackedSize(images.slice(0, n + 1)))) n++;
  return n;
}

/** The images one under another on white, with a gap between them. */
export function stack(images) {
  const [width, rows] = stackedSize(images);
  const data = new Uint8Array(width * rows * 4).fill(255);
  let top = 0;
  for (const image of images) {
    for (let y = 0; y < image.height; y++) {
      data.set(image.data.subarray(y * image.width * 4, (y + 1) * image.width * 4), (top + y) * width * 4);
    }
    top += image.height + GAP;
  }
  return { width, height: rows, data };
}
