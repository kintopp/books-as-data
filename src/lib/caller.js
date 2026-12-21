// The hosted caller's IP, sent to the library as X-Forwarded-For: the library allowlists
// our Railway egress IPs and counts its limits per forwarded IP instead. Outside a hosted
// request (stdio, CLI) there is no store, and the backend sees the user's own address.

import { AsyncLocalStorage } from 'node:async_hooks';
import { isIP } from 'node:net';
import { isLibraryOrigin } from './egress.js';

const store = new AsyncLocalStorage();

// Railway's edge overwrites X-Real-IP with the peer it saw, on every public request.
// X-Forwarded-For is not read: a client could forge entries the library would trust.
export function callerIpFrom(headers) {
  const raw = headers['x-real-ip'];
  const ip = typeof raw === 'string' ? raw.trim() : '';
  return isIP(ip) ? ip : undefined;
}

export const runAsCaller = (ip, fn) => store.run(ip, fn);

// A direct caller's IP is personal data: it goes only to the library's own origins,
// never to an outside service or any other host.
export function forwardedFor(url) {
  const ip = store.getStore();
  return ip && isLibraryOrigin(URL.parse(url)?.origin) ? ip : undefined;
}
