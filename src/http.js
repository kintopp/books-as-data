#!/usr/bin/env node
// Entry point: serve the MCP server over stateless Streamable HTTP (after skkg-mcp).
// src/index.js is the stdio entry, and the only one the .mcpb bundle ships. stdout is
// unused; every log line is JSON on stderr.

import { createServer as createHttpServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createServer } from './server.js';
import { useHostedLog, clientFields } from './lib/tool.js';
import { getAccessToken } from './lib/auth.js';
import { callerIpFrom, runAsCaller } from './lib/caller.js';
import { parseAllowedOrigins, isAllowedOrigin, allowedHosts, isAllowedHost, bindHost } from './lib/origin.js';
import { SERVER_NAME, SERVER_VERSION } from './config.js';
import {
  HTTP_PORT, HTTP_MAX_BODY_BYTES, HTTP_RESPONSE_TIMEOUT_MS, HTTP_MAX_INFLIGHT,
  HTTP_MAX_BATCH, HTTP_BODY_TIMEOUT_MS, HTTP_MAX_READING,
  MCP_ALLOWED_ORIGINS, MCP_ALLOWED_HOSTS, MCP_BIND_HOST, RAILWAY_PUBLIC_DOMAIN, GLAMA_CLAIM,
  DEPLOYED_COMMIT, HTTP_BUSY_RETRY_AFTER_S, HTTP_CORS_MAX_AGE_S, HTTP_DRAIN_MS,
} from './http-config.js';

// userAgent() reads this per request, so setting it after the imports still tags every call.
process.env.SGBR_ENTRY_POINT ||= 'http';

// An explicit level: Railway files a stderr line without one as an error.
const log = (level, msg, err) => console.error(JSON.stringify({
  level, server: SERVER_NAME, msg, ...(err && { error: err.stack ?? String(err) }),
}));

// Exiting fails the deploy's health check, so Railway keeps the previous deployment serving.
function refuse(msg) {
  log('error', msg);
  process.exit(1);
}

// A shared endpoint must not serve ACL-restricted records to everyone who has the URL,
// and the MCP spec forbids passing a client's token through.
if (getAccessToken()) {
  refuse('SGBR_ACCESS_TOKEN is set: the HTTP entry serves anonymous access only. Unset it.');
}

useHostedLog();

const BIND_HOST = bindHost(MCP_BIND_HOST, RAILWAY_PUBLIC_DOMAIN);
let origins, hosts;
try {
  origins = parseAllowedOrigins(MCP_ALLOWED_ORIGINS);
  hosts = allowedHosts(MCP_ALLOWED_HOSTS, RAILWAY_PUBLIC_DOMAIN, BIND_HOST);
} catch (err) {
  refuse(err.message);
}
if (origins === '*') log('warn', 'origin validation disabled (MCP_ALLOWED_ORIGINS=*)');
if (hosts.length === 0) log('warn', `Host validation off: bound to ${BIND_HOST} with no MCP_ALLOWED_HOSTS`);

// The token is public by design, but anything else in it would be served verbatim.
if (GLAMA_CLAIM !== undefined && !/^[A-Za-z0-9_-]{1,200}$/.test(GLAMA_CLAIM)) {
  refuse('SGBR_GLAMA_CLAIM is not a Glama claim token (letters, digits, "_" and "-" only).');
}

// The plugins' signet, served for clients that show a connector's icon. An npm install
// ships no plugin/, so the icon routes then stay 404 rather than failing the start.
const icon = await readFile(new URL('../plugin/books-as-data/assets/logo.png', import.meta.url)).catch(() => null);
const icons = icon && RAILWAY_PUBLIC_DOMAIN
  ? [{ src: `https://${RAILWAY_PUBLIC_DOMAIN}/icon.png`, mimeType: 'image/png', sizes: ['512x512'] }]
  : undefined;

// Static on purpose: nothing from the request may reach the page.
const landing = await readFile(new URL('./landing.html', import.meta.url));

// The revision that replaced `initialize` with a per-request envelope, which the tool-call
// line reads. Revisions are dates, so an earlier one sorts lower.
const ENVELOPE_REVISION = '2026-07-28';

// Stateless 2025 clients name themselves only in `initialize`, a request of its own whose
// instance closes holding that identity; the tool calls that follow carry none.
function logInitialize(mcp) {
  const { server } = mcp;
  server.onclose = () => {
    const protocol = server.getNegotiatedProtocolVersion();
    const info = server.getClientVersion();
    if (!info || !protocol || protocol >= ENVELOPE_REVISION) return;
    console.error(JSON.stringify({
      level: 'info', server: SERVER_NAME, msg: 'initialize', ...clientFields(info, protocol, server.getClientCapabilities()),
    }));
  };
  return mcp;
}

const handler = createMcpHandler(() => logInitialize(createServer({ icons })), {
  maxRequestBodySize: HTTP_MAX_BODY_BYTES,
  onerror: (err) => log('error', 'transport error', err),
});

let inflight = 0; // tool calls being answered
let reading = 0; // requests whose body is still arriving

function sendJson(res, status, body, headers = {}) {
  if (res.headersSent || res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), ...headers });
  res.end(payload);
}

function handlePreflight(req, res) {
  res.writeHead(204, {
    'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] ?? 'Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name',
    'Access-Control-Max-Age': String(HTTP_CORS_MAX_AGE_S),
  });
  res.end();
}

// toNodeHandler never flushes, and a 2025 SSE answer writes nothing until the tool result or
// the keep-alive; the headers must commit before that for the client and the proxy.
function flushOnWriteHead(res) {
  const { writeHead } = res;
  res.writeHead = (...args) => {
    writeHead.apply(res, args);
    res.flushHeaders();
    return res;
  };
}

const BUSY = { 'Retry-After': String(HTTP_BUSY_RETRY_AFTER_S) };

// What a request asks for: its messages, and the slots it takes. The SDK runs every message of
// a batch at once, so a slot per request would let one batch take the whole server.
async function weigh(request) {
  const body = request.method === 'POST' ? await request.clone().json().catch(() => undefined) : undefined;
  if (!Array.isArray(body)) return { messages: 1, slots: 1, batch: false };
  const calls = body.filter((m) => m?.method === 'tools/call').length;
  return { messages: body.length, slots: Math.max(1, calls), batch: true };
}

async function handleTransport(req, res) {
  // Nothing here decodes bodies; refusing them keeps any later decoder off the request path.
  const encoding = req.headers['content-encoding']?.trim().toLowerCase();
  if (encoding && encoding !== 'identity') {
    sendJson(res, 415, { error: 'Compressed request bodies are not accepted' }, { 'Accept-Encoding': 'identity', Connection: 'close' });
    return;
  }
  if (inflight >= HTTP_MAX_INFLIGHT || reading >= HTTP_MAX_READING) {
    sendJson(res, 503, { error: 'Server busy' }, BUSY);
    return;
  }
  let held = 0;
  let cut = false;
  reading++;
  let isReading = true;
  const bodyRead = () => {
    if (!isReading) return;
    isReading = false;
    reading--;
    clearTimeout(bodyGuard);
  };
  const bodyGuard = setTimeout(() => {
    cut = true;
    sendJson(res, 408, { error: 'Request body timeout' }, { Connection: 'close' });
  }, HTTP_BODY_TIMEOUT_MS);
  // Wall clock, not res.setTimeout: SSE keep-alive frames would reset an idle timer.
  const guard = setTimeout(() => {
    cut = true;
    if (!res.headersSent) sendJson(res, 504, { error: 'Request timeout' });
    else res.destroy();
  }, HTTP_RESPONSE_TIMEOUT_MS);
  res.once('close', () => {
    clearTimeout(guard);
    bodyRead();
    inflight -= held;
  });

  // toNodeHandler calls this once the whole body has arrived.
  const admit = async (request, options) => {
    bodyRead();
    const { messages, slots, batch } = await weigh(request);
    // The close above has already run, so a slot taken now would never come back.
    if (request.signal.aborted) return new Response(null, { status: 503 });
    const tooLong = messages > HTTP_MAX_BATCH;
    const busy = !tooLong && inflight + slots > HTTP_MAX_INFLIGHT;
    if (batch) {
      console.error(JSON.stringify({
        level: 'info', server: SERVER_NAME, msg: 'batch', messages, calls: slots, ok: !tooLong && !busy,
      }));
    }
    if (tooLong) {
      const message = `Batch must not exceed ${HTTP_MAX_BATCH} messages; send the rest in further requests.`;
      return Response.json({ jsonrpc: '2.0', error: { code: -32600, message }, id: null }, { status: 400 });
    }
    if (busy) return Response.json({ error: 'Server busy' }, { status: 503, headers: BUSY });
    held = slots;
    inflight += slots;
    const response = await handler.fetch(request, options);
    // Nobody reads a response that arrives after the guard answered, and an unread SSE body
    // queues keep-alive chunks forever. An already-aborted signal does not tear it down either.
    if (request.signal.aborted) response.body?.cancel().catch(() => {});
    return response;
  };
  const handleRequest = toNodeHandler({ fetch: admit }, {
    maxRequestBodySize: HTTP_MAX_BODY_BYTES,
    // ECONNRESET is the client dropping the socket while sending its body, not a server failure.
    onerror: (err) => { if (!cut && err.code !== 'ECONNRESET') log('error', 'request failed', err); },
  });

  flushOnWriteHead(res);
  // Only Railway's edge vouches for X-Real-IP; anywhere else the client can write it.
  try {
    await runAsCaller(RAILWAY_PUBLIC_DOMAIN ? callerIpFrom(req.headers) : undefined, () => handleRequest(req, res));
  } catch (err) {
    // After a 408 or 504, toNodeHandler's unconditional writeHead throws ERR_HTTP_HEADERS_SENT.
    if (!cut || err.code !== 'ERR_HTTP_HEADERS_SENT') throw err;
  }
}

// MCP clients never accept text/html, so only a browser's navigation gets the page.
const wantsPage = (req) => req.method === 'GET' && /\btext\/html\b/i.test(req.headers.accept ?? '');

async function handleMcp(req, res) {
  res.setHeader('X-Accel-Buffering', 'no');
  // One URL answers HTML or MCP by Accept, so no cache may hand one to the other.
  res.setHeader('Vary', 'Accept, Origin');
  if (!isAllowedHost(req.headers.host, hosts)) {
    sendJson(res, 403, { error: 'Forbidden host' });
    return;
  }
  const { origin } = req.headers;
  if (!isAllowedOrigin(origin, origins)) {
    sendJson(res, 403, { error: 'Forbidden origin' });
    return;
  }
  if (origin !== undefined && origin !== 'null') {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  if (req.method === 'OPTIONS') return handlePreflight(req, res);
  if (wantsPage(req)) {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': landing.length,
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'",
    });
    res.end(landing);
    return;
  }
  // The SDK answers GET and DELETE with 405: the server is stateless.
  if (['POST', 'GET', 'DELETE'].includes(req.method)) return handleTransport(req, res);
  sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' });
}

// Public on purpose: the platform's health check.
const health = () => ({
  status: 'ok',
  server: SERVER_NAME,
  version: SERVER_VERSION,
  commit: DEPLOYED_COMMIT,
  node: process.version,
});

let draining = false;

const server = createHttpServer((req, res) => {
  // A kept-alive socket would otherwise hold server.close() open until its idle timeout.
  res.once('close', () => { if (draining) server.closeIdleConnections(); });
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // No includeSubDomains: other people's apps share Railway's up.railway.app.
  res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  // Node's parser accepts targets such as `//%` that URL rejects; a throw here would kill the process.
  const pathname = URL.parse(req.url ?? '/', 'http://localhost')?.pathname;
  if (pathname === undefined) {
    sendJson(res, 400, { error: 'Bad request target' });
  } else if (pathname === '/mcp') {
    handleMcp(req, res).catch((err) => {
      log('error', 'unhandled', err);
      if (res.headersSent) res.destroy();
      else sendJson(res, 500, { error: 'Internal server error' });
    });
  } else if (pathname === '/health' && req.method === 'GET') {
    // No Host check: platform health probes use their own Host.
    sendJson(res, 200, health());
  } else if (icon && (pathname === '/icon.png' || pathname === '/favicon.ico') && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': icon.length, 'cache-control': 'public, max-age=86400' });
    res.end(icon);
  } else if (GLAMA_CLAIM && pathname === '/.well-known/glama.json' && req.method === 'GET') {
    sendJson(res, 200, { $schema: 'https://glama.ai/mcp/schemas/connector.json', claim: GLAMA_CLAIM });
  } else {
    sendJson(res, 404, { error: 'Not found' });
  }
});

server.listen(HTTP_PORT, BIND_HOST);
await once(server, 'listening');
const { address, port } = server.address();
log('info', `listening on ${address}:${port}`);

process.once('SIGTERM', () => {
  log('info', 'SIGTERM: draining');
  draining = true;
  setTimeout(() => process.exit(0), HTTP_DRAIN_MS).unref();
  server.closeIdleConnections();
  server.close(async () => {
    await handler.close();
    process.exit(0);
  });
});
