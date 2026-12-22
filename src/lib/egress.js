// The hosts this server may contact. fetchWithRetry checks every request and every
// redirect hop against them, so a new call site or a redirect cannot reach another
// host. Railway has no egress rules, so this check is the only enforcement.

import { GRAPHQL_ENDPOINT, FULLTEXT_ENDPOINT_BASE, IMAGE_ENDPOINT_BASE, OCR_ENDPOINT_BASE } from '../config.js';

const originOf = (url) => URL.parse(url)?.origin;

// The library's own hosts, following the SGBR_*_ENDPOINT overrides. Only these
// receive the hosted caller's IP (src/lib/caller.js).
const LIBRARY = new Set(
  [GRAPHQL_ENDPOINT, FULLTEXT_ENDPOINT_BASE, IMAGE_ENDPOINT_BASE, OCR_ENDPOINT_BASE].map(originOf).filter(Boolean),
);

// Outside services, one frozen { name, origin } entry each. Fixed in code: no
// environment variable may add to it. Adding one also needs a line in the README's
// privacy statement saying what the service receives, and a test
// (docs/deploy.md, "Network egress").
export const OUTSIDE_ORIGINS = Object.freeze([
  Object.freeze({ name: 'Schweizerisches Idiotikon', origin: 'https://digital.idiotikon.ch' }),
  Object.freeze({ name: 'Wörterbuchnetz', origin: 'https://api.woerterbuchnetz.de' }),
]);

export const isLibraryOrigin = (origin) => LIBRARY.has(origin);
const isOutsideOrigin = (origin) => OUTSIDE_ORIGINS.some((e) => e.origin === origin);

// The reason a request to `url` is refused, or null when it is allowed. `from` is the
// URL that redirected to it: an outside service may redirect only within its own origin.
export function egressRefusal(url, from, { isOutside = isOutsideOrigin } = {}) {
  const origin = originOf(url);
  if (!origin || origin === 'null') return `a request to ${String(url).slice(0, 80)} is not an allowed URL`;
  if (from) {
    const fromOrigin = originOf(from);
    if (isOutside(fromOrigin) && origin !== fromOrigin) return `${fromOrigin} redirected to another host, ${origin}`;
  }
  if (isLibraryOrigin(origin) || isOutside(origin)) return null;
  return `${origin} is not a host this server may contact`;
}

// No error code on the error or a cause, so the retry loop treats it as final.
export function assertEgress(url, from) {
  const reason = egressRefusal(url, from);
  if (reason) throw new Error(`Refused: ${reason}.`);
}
