// The Streamable HTTP entry (src/http.js), spawned on a free port and spoken to with raw fetch:
// the SDK client cannot speak the 2026-07-28 wire. The backend is a loopback stub
// (stub-backend.js#startStubServer), so the suite stays offline.
//
// How it could fail:
// - it starts with SGBR_ACCESS_TOKEN set, or its refusal quotes the token
// - the MCP endpoint answers on a path other than /mcp, or another path answers anything but 404
// - /health is closed or checks the Host
// - /icon.png or /favicon.ico serves anything but the signet PNG, or checks the Host
// - /.well-known/glama.json answers without SGBR_GLAMA_CLAIM, or serves anything but the claim
//   document with it; a malformed token starts the server
// - serverInfo names no icon on the public host, or names one when there is no public host
// - it lists other tools than stdio, or a tool call fails on either protocol revision
// - an unsupported revision, a header/envelope mismatch or a missing envelope is not a 400 with
//   -32022 (listing the supported revisions), -32020 or -32602 (naming what is missing)
// - its backend requests are not tagged `(http)` in the User-Agent
// - a backend request lacks the caller's X-Real-IP as X-Forwarded-For, passes on a client's
//   own X-Forwarded-For or a malformed X-Real-IP, carries another concurrent caller's IP,
//   the log records an IP, or an X-Real-IP is passed on where no Railway edge wrote it
// - a foreign or malformed Origin passes, or claude.ai or Origin: null is refused; with a
//   configured host or RAILWAY_PUBLIC_DOMAIN a foreign Host passes; a local run listens beyond
//   loopback or answers a foreign Host (DNS rebinding); a bind beyond loopback with no host
//   configured refuses its callers, or turns the check off without a warning;
//   MCP_ALLOWED_ORIGINS=* turns the Origin check off without a warning
// - a bad allowlist entry starts a server that refuses every request, instead of exiting with its name
// - the wall-clock guard exceeds Claude's 240 s per call, or cuts a default request's retries short
// - GET or DELETE on the endpoint is not 405; a body over 1 MiB is not 413; a compressed body is decoded
// - a browser's GET on the endpoint gets anything but the static page, the page can run a script or be
//   framed, an MCP client's GET gets the page, or an endpoint answer lacks Vary: Accept
// - a response of any route lacks X-Content-Type-Options: nosniff, or an HSTS header of at least a year
//   that leaves other subdomains alone
// - a slow call is not cut at the wall-clock guard, or keeps reaching the backend after it; the request
//   over the in-flight limit is not 503; a 2025 SSE answer holds back its headers until the tool is done
// - a batch's calls are not counted against the in-flight limit, a batch over the limit is run or
//   refused without naming the limit, a batch within it is refused, or a batch leaves no log line
// - requests whose body never arrives keep others out, or are never cut
// - importing the stdio server reads the HTTP entry's env
// - a call is not logged, a log line has no level or a failure no error_type, or it holds the
//   input or an error that quotes it
// - a 2026 call's line lacks its envelope's client, version and revision; a 2025 `initialize` is not
//   logged once with its client, revision and capability names; a 2026 request or a 2025 follow-up
//   writes an `initialize` line; a client-supplied field is logged uncapped
// - SIGTERM drops a call in flight

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { ENVELOPE, MODERN_VERSION, ROOT, withClient } from './helpers.js';
import { makeRouter, startStubServer } from './stub-backend.js';

const HTTP_ENTRY = join(ROOT, 'src', 'http.js');
const LEGACY = '2025-06-18';
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const ocr = { 'text:1': 'Seite 1 in Basel', 'text:2': 'Seite 2 in Basel' };
let fast, slow;
before(async () => {
  // An unknown id is an empty result, which the handler refuses by quoting the id.
  fast = await startStubServer(makeRouter({ ocr, graphql: { Get: { get: { id: '', result: [] } } } }));
  slow = await startStubServer(makeRouter({ ocr }), { delayMs: 1000 });
});
after(async () => { await fast?.close(); await slow?.close(); });

// A distinct scan id per call, so no response cache answers a call the test needs to reach the backend.
let scans = 0;
const locateArgs = () => ({ phrase: 'in Basel', engine: 'page_scan', scan_id: `HTTPTEST-${++scans}`, start_page: 1, max_pages: 3 });

// Nothing inherited may reach the child: the default endpoints are production.
const INHERITED = /^(SGBR_|MCP_ALLOWED_|RAILWAY_)|^(PORT|MCP_BIND_HOST)$/;
function childEnv(env, backend) {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !INHERITED.test(k)));
  return { ...base, PORT: '0', ...backend.env, ...env };
}

// Spawns src/http.js on a free port, resolved once it prints its listening line.
async function boot(env = {}, backend = fast) {
  const child = spawn(process.execPath, [HTTP_ENTRY], { cwd: ROOT, env: childEnv(env, backend), stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  const exited = once(child, 'exit');
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start in 10 s; stderr: ${stderr}`)), 10_000);
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      const m = /listening on [^"\s]+:(\d+)/.exec(stderr);
      if (m) { clearTimeout(timer); resolve(`http://127.0.0.1:${m[1]}`); }
    });
    child.on('exit', () => { clearTimeout(timer); reject(new Error(`server exited early; stderr: ${stderr}`)); });
  });
  return {
    url,
    mcp: `${url}/mcp`,
    child,
    stderr: () => stderr,
    lines: () => stderr.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)),
    exited: exited.then(([code]) => code),
    stop: async () => { if (child.exitCode === null) child.kill('SIGKILL'); await exited; },
  };
}

async function withServer(env, fn, backend) {
  const server = await boot(env, backend);
  try {
    return await fn(server);
  } finally {
    await server.stop();
  }
}

// A child expected to refuse to start; resolves with its exit code and stderr.
async function refusal(env) {
  const child = spawn(process.execPath, [HTTP_ENTRY], { cwd: ROOT, env: childEnv(env, fast), stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  // A server that starts anyway is killed, so the test fails instead of hanging.
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
  const [code] = await once(child, 'exit');
  clearTimeout(timer);
  const error = stderr.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)).find((l) => l.level === 'error');
  return { code, stderr, error };
}

const parseBody = (text) => { try { return JSON.parse(text.replace(/^event:.*\ndata: /m, '')); } catch { return null; } };

async function post(server, headers, body, url = server.mcp) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, body: parseBody(await res.text()) };
}

const modern = (server, method, params = {}, name, headers = {}) => post(server,
  { 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': method, ...(name && { 'mcp-name': name }), ...headers },
  { jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: ENVELOPE } });
const call = (server, name, args) => modern(server, 'tools/call', { name, arguments: args }, name);
const legacy = (server, method, params = {}) => post(server, { 'mcp-protocol-version': LEGACY },
  { jsonrpc: '2.0', id: 2, method, params });

// A raw GET of /health with a chosen Host.
const healthWithHost = (server, host) => new Promise((resolve, reject) => {
  const req = request(`${server.url}/health`, { headers: { host } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
  req.on('error', reject);
  req.end();
});

// A raw request: fetch() forbids setting Host.
const statusWithHost = (server, host) => new Promise((resolve, reject) => {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: ENVELOPE } });
  const req = request(server.mcp, {
    method: 'POST',
    headers: { 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': 'tools/list', host, 'content-type': 'application/json',
      accept: 'application/json, text/event-stream', 'content-length': Buffer.byteLength(body) },
  }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
  req.on('error', reject);
  req.end(body);
});

test('it refuses to start with SGBR_ACCESS_TOKEN set, and never quotes the token', async () => {
  const { code, stderr, error } = await refusal({ SGBR_ACCESS_TOKEN: 'token-marker-4711' });
  assert.equal(code, 1, stderr);
  assert.doesNotMatch(stderr, /listening on/);
  assert.match(error?.msg ?? '', /^SGBR_ACCESS_TOKEN is set: the HTTP entry serves anonymous access only/);
  assert.doesNotMatch(stderr, /token-marker-4711/);
});

test('only /mcp is the endpoint; every other path is 404', async () => {
  await withServer({}, async (server) => {
    const init = { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: 't', version: '0' } };
    const rpc = { jsonrpc: '2.0', id: 1, method: 'initialize', params: init };
    const ok = await post(server, { 'mcp-protocol-version': LEGACY }, rpc);
    assert.equal(ok.status, 200);
    assert.equal(ok.body?.result?.serverInfo?.name, 'books-as-data');
    for (const path of ['/', '/mcp/', '/MCP', '/mcp/x', '/a/mcp']) {
      const res = await post(server, { 'mcp-protocol-version': LEGACY }, rpc, `${server.url}${path}`);
      assert.equal(res.status, 404, path);
    }
  });
});

test('/health is public and reports the version and commit', async () => {
  await withServer({ RAILWAY_GIT_COMMIT_SHA: 'abc123', MCP_ALLOWED_HOSTS: 'mcp.example.org' }, async (server) => {
    const res = await fetch(`${server.url}/health`);
    assert.equal(res.status, 200);
    const text = await res.text();
    const body = JSON.parse(text);
    assert.equal(body.status, 'ok');
    assert.equal(body.server, 'books-as-data');
    assert.match(body.version, /^\d+\.\d+\.\d+/);
    assert.equal(body.commit, 'abc123');
    assert.match(body.node, /^v24\./);
    assert.equal((await fetch(`${server.url}/health`, { method: 'POST' })).status, 404);
  });
});

test('/.well-known/glama.json serves the Glama claim only when SGBR_GLAMA_CLAIM is set', async () => {
  const path = '/.well-known/glama.json';
  await withServer({}, async (server) => {
    assert.equal((await fetch(`${server.url}${path}`)).status, 404);
  });
  await withServer({ SGBR_GLAMA_CLAIM: ' glama_claim_abc-123 ', MCP_ALLOWED_HOSTS: 'mcp.example.org' }, async (server) => {
    const res = await fetch(`${server.url}${path}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^application\/json/);
    assert.deepEqual(await res.json(), { $schema: 'https://glama.ai/mcp/schemas/connector.json', claim: 'glama_claim_abc-123' });
    assert.equal((await fetch(`${server.url}${path}`, { method: 'POST' })).status, 404);
  });
});

test('a malformed SGBR_GLAMA_CLAIM stops the server at startup', async () => {
  const { code, stderr, error } = await refusal({ SGBR_GLAMA_CLAIM: 'glama_claim_x"}' });
  assert.equal(code, 1, stderr);
  assert.doesNotMatch(stderr, /listening on/);
  assert.match(error?.msg ?? '', /^SGBR_GLAMA_CLAIM is not a Glama claim token/, stderr);
});

test('the signet is public at /icon.png and /favicon.ico', async () => {
  const logo = readFileSync(join(ROOT, 'plugin', 'books-as-data', 'assets', 'logo.png'));
  await withServer({ MCP_ALLOWED_HOSTS: 'mcp.example.org' }, async (server) => {
    for (const path of ['/icon.png', '/favicon.ico']) {
      const res = await fetch(`${server.url}${path}`);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get('content-type'), 'image/png', path);
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), logo, path);
      assert.equal((await fetch(`${server.url}${path}`, { method: 'POST' })).status, 404, path);
    }
  });
});

test('serverInfo names the icon on the public host, and none without one', async () => {
  const init = { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: 't', version: '0' } };
  const rpc = { jsonrpc: '2.0', id: 1, method: 'initialize', params: init };
  await withServer({}, async (server) => {
    const info = (await post(server, { 'mcp-protocol-version': LEGACY }, rpc)).body?.result?.serverInfo;
    assert.equal(info?.icons, undefined);
    assert.equal(info?.title, undefined, 'a title breaks Claude Desktop\'s tool search');
  });
  await withServer({ RAILWAY_PUBLIC_DOMAIN: 'mcp.example.org' }, async (server) => {
    const res = await new Promise((resolve, reject) => {
      const body = JSON.stringify(rpc);
      const req = request(server.mcp, {
        method: 'POST',
        headers: { 'mcp-protocol-version': LEGACY, host: 'mcp.example.org', 'content-type': 'application/json',
          accept: 'application/json, text/event-stream', 'content-length': Buffer.byteLength(body) },
      }, (r) => { let t = ''; r.on('data', (c) => { t += c; }); r.on('end', () => resolve(parseBody(t))); });
      req.on('error', reject);
      req.end(body);
    });
    const icon = res?.result?.serverInfo?.icons?.[0];
    assert.equal(icon?.src, 'https://mcp.example.org/icon.png');
    assert.equal(icon?.mimeType, 'image/png');
    assert.match(res?.result?.serverInfo?.websiteUrl ?? '', /^https:\/\//);
  });
});

test('both protocol revisions list the tools of the stdio server and call one', async () => {
  const stdio = await withClient('http-compare', async (client) => (await client.listTools()).tools.map((t) => t.name).sort(),
    { env: fast.env });
  await withServer({}, async (server) => {
    assert.deepEqual((await legacy(server, 'tools/list')).body.result.tools.map((t) => t.name).sort(), stdio);
    const old = await legacy(server, 'tools/call', { name: 'sgbr_locate_text', arguments: locateArgs() });
    assert.equal(old.status, 200);
    assert.equal(old.body?.result?.isError, undefined, JSON.stringify(old.body));
    assert.equal(old.body.result.structuredContent.hits.length, 2);

    const list = await modern(server, 'tools/list');
    assert.match(list.headers.get('content-type'), /^application\/json/);
    assert.deepEqual(list.body.result.tools.map((t) => t.name).sort(), stdio);
    const now = await call(server, 'sgbr_locate_text', locateArgs());
    assert.equal(now.body?.result?.structuredContent?.hits?.length, 2, JSON.stringify(now.body));
  });
});

// SDK behaviour, pinned so an SDK upgrade that changes what a client is told fails here first.
test('a bad revision, a header/envelope mismatch and a missing envelope are 400s a client can act on', async () => {
  await withServer({}, async (server) => {
    const bogus = '1900-01-01';
    const unsupported = await post(server, { 'mcp-protocol-version': bogus, 'mcp-method': 'tools/list' },
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { ...ENVELOPE, 'io.modelcontextprotocol/protocolVersion': bogus } } });
    assert.equal(unsupported.status, 400);
    assert.equal(unsupported.body.error.code, -32022);
    assert.ok(unsupported.body.error.data.supported.includes(MODERN_VERSION), JSON.stringify(unsupported.body));
    assert.equal(unsupported.body.error.data.requested, bogus);

    const mismatch = await post(server, { 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': 'tools/list' },
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { ...ENVELOPE, 'io.modelcontextprotocol/protocolVersion': LEGACY } } });
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.body.error.code, -32020);
    assert.equal(mismatch.body.error.data.mismatch.header, MODERN_VERSION);

    const bare = await post(server, { 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': 'tools/list' },
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    assert.equal(bare.status, 400);
    assert.equal(bare.body.error.code, -32602);
    assert.deepEqual(bare.body.error.data.envelope.missing, ['_meta']);
  });
});

test('every backend request carries the http entry point in its User-Agent', async () => {
  const backend = await startStubServer(makeRouter({ ocr }));
  try {
    await withServer({}, async (server) => {
      const res = await call(server, 'sgbr_locate_text', locateArgs());
      assert.equal(res.body?.result?.isError, undefined, JSON.stringify(res.body));
    }, backend);
    const agents = backend.userAgents();
    assert.ok(agents.length > 0);
    for (const ua of agents) assert.match(ua, /^ub-sgbr-mcp\/\S+ \(http\)$/);
  } finally {
    await backend.close();
  }
});

// A locate call carrying the given request headers, and the distinct X-Forwarded-For values
// the stub backend saw for its scan.
const locateAs = (server, scan, headers) => modern(server, 'tools/call',
  { name: 'sgbr_locate_text', arguments: { ...locateArgs(), scan_id: scan } }, 'sgbr_locate_text', headers);
const ipsFor = (seen, scan) => [...new Set(seen.filter((r) => r.path.includes(scan)).map((r) => r.ip))];

// Set by Railway, whose edge writes X-Real-IP.
const RAILWAY = { RAILWAY_PUBLIC_DOMAIN: 'mcp.example.org', MCP_BIND_HOST: '127.0.0.1' };

test('backend requests carry the caller\'s X-Real-IP as X-Forwarded-For, never a forged chain', async () => {
  const backend = await startStubServer(makeRouter({ ocr }));
  try {
    await withServer(RAILWAY, async (server) => {
      const res = await locateAs(server, 'XFF-REAL');
      assert.equal(res.body?.result?.isError, undefined, JSON.stringify(res.body));
      await locateAs(server, 'XFF-FORGED', { 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1, 198.51.100.2' });
      await locateAs(server, 'XFF-JUNK', { 'x-real-ip': '203.0.113.9, 198.51.100.3' });
      await sleep(100);
      assert.doesNotMatch(server.stderr(), /203\.0\.113|198\.51\.100/, 'the log holds no IP');
    }, backend);
    const seen = backend.forwarded();
    assert.deepEqual(ipsFor(seen, 'XFF-REAL'), [undefined], JSON.stringify(seen));
    assert.deepEqual(ipsFor(seen, 'XFF-FORGED'), ['203.0.113.7'], JSON.stringify(seen));
    assert.deepEqual(ipsFor(seen, 'XFF-JUNK'), [undefined], JSON.stringify(seen));
  } finally {
    await backend.close();
  }
});

test('overlapping calls each forward their own caller\'s IP', async () => {
  await withServer(RAILWAY, async (server) => {
    const results = await Promise.all([
      locateAs(server, 'XFF-ONE', { 'x-real-ip': '203.0.113.1' }),
      locateAs(server, 'XFF-TWO', { 'x-real-ip': '2001:db8::2' }),
    ]);
    for (const r of results) assert.equal(r.status, 200);
  }, slow);
  const seen = slow.forwarded();
  assert.deepEqual(ipsFor(seen, 'XFF-ONE'), ['203.0.113.1'], JSON.stringify(seen));
  assert.deepEqual(ipsFor(seen, 'XFF-TWO'), ['2001:db8::2'], JSON.stringify(seen));
});

test('without Railway in front, a client\'s X-Real-IP is not passed on', async () => {
  const backend = await startStubServer(makeRouter({ ocr }));
  try {
    await withServer({}, async (server) => {
      const res = await locateAs(server, 'XFF-SELF', { 'x-real-ip': '203.0.113.7' });
      assert.equal(res.body?.result?.isError, undefined, JSON.stringify(res.body));
    }, backend);
    const seen = backend.forwarded();
    assert.ok(seen.some((r) => r.path.includes('XFF-SELF')));
    assert.deepEqual(ipsFor(seen, 'XFF-SELF'), [undefined], JSON.stringify(seen));
  } finally {
    await backend.close();
  }
});

test('Origin: claude.ai and Origin: null pass, a foreign or malformed Origin is 403', async () => {
  await withServer({}, async (server) => {
    const status = async (origin) => (await modern(server, 'tools/list', {}, undefined, { origin })).status;
    assert.equal(await status('https://evil.example'), 403);
    assert.equal(await status('not a url'), 403);
    assert.equal(await status('https://claude.ai'), 200);
    assert.equal(await status('https://www.claude.ai'), 200);
    assert.equal(await status('null'), 200);
    const ok = await fetch(server.mcp, { method: 'OPTIONS', headers: { origin: 'https://claude.ai' } });
    assert.equal(ok.status, 204);
    assert.equal(ok.headers.get('access-control-allow-origin'), 'https://claude.ai');
    assert.equal((await fetch(server.mcp, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } })).status, 403);
  });
  await withServer({ MCP_ALLOWED_ORIGINS: 'https://*.example.org' }, async (server) => {
    const status = async (origin) => (await modern(server, 'tools/list', {}, undefined, { origin })).status;
    assert.equal(await status('https://a.example.org'), 200);
    assert.equal(await status('https://claude.ai'), 403, 'MCP_ALLOWED_ORIGINS replaces the defaults');
  });
});

test('Host: a configured host or RAILWAY_PUBLIC_DOMAIN turns the check on, and /health is exempt', async () => {
  for (const env of [{ MCP_ALLOWED_HOSTS: 'mcp.example.org' }, { RAILWAY_PUBLIC_DOMAIN: 'mcp.example.org' }]) {
    await withServer(env, async (server) => {
      assert.equal(await statusWithHost(server, 'evil.example'), 403, JSON.stringify(env));
      assert.equal(await statusWithHost(server, 'mcp.example.org'), 200, JSON.stringify(env));
      assert.equal(await statusWithHost(server, 'MCP.example.org:8443'), 200, JSON.stringify(env));
      assert.equal(await healthWithHost(server, 'evil.example'), 200, JSON.stringify(env));
    });
  }
});

test('a local run listens on loopback and answers only loopback names', async () => {
  await withServer({}, async (server) => {
    assert.match(server.stderr(), /listening on 127\.0\.0\.1:\d+/);
    assert.equal(await statusWithHost(server, 'evil.example'), 403);
    assert.equal(await statusWithHost(server, 'localhost:3000'), 200);
    assert.equal(await statusWithHost(server, '127.0.0.1'), 200);
    assert.equal(await healthWithHost(server, 'evil.example'), 200, '/health is exempt');
  });
});

test('a bind beyond loopback with no host configured turns the Host check off, with a warning', async () => {
  await withServer({ MCP_BIND_HOST: '0.0.0.0' }, async (server) => {
    assert.match(server.stderr(), /listening on 0\.0\.0\.0:\d+/);
    assert.equal(await statusWithHost(server, 'anything.example'), 200);
    assert.ok(server.lines().some((l) => l.level === 'warn' && /Host validation off/.test(l.msg)), server.stderr());
  });
});

test('MCP_ALLOWED_ORIGINS=* serves a foreign Origin and its preflight, with a warning', async () => {
  await withServer({ MCP_ALLOWED_ORIGINS: '*' }, async (server) => {
    assert.equal((await modern(server, 'tools/list', {}, undefined, { origin: 'https://evil.example' })).status, 200);
    const pre = await fetch(server.mcp, { method: 'OPTIONS', headers: {
      origin: 'https://evil.example', 'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type, accept, mcp-protocol-version' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), 'https://evil.example');
    assert.ok(server.lines().some((l) => l.level === 'warn' && /origin validation disabled/.test(l.msg)), server.stderr());
  });
});

test('a bad allowlist entry stops the server at startup, naming the entry', async () => {
  for (const [name, entry] of [['MCP_ALLOWED_HOSTS', 'mcp.example.org:port'], ['MCP_ALLOWED_ORIGINS', 'foo*.example']]) {
    const { code, stderr, error } = await refusal({ [name]: entry });
    assert.equal(code, 1, stderr);
    assert.doesNotMatch(stderr, /listening on/);
    assert.ok(error?.msg.startsWith(`${name}: "${entry}" is not a hostname`), stderr);
  }
});

test('the wall-clock guard stays under Claude\'s 240 s per call and outlasts a default request\'s retries', () => {
  const read = (env) => {
    const out = spawnSync(process.execPath,
      ['--input-type=module', '-e', "const c = await import('./src/config.js'); const h = await import('./src/http-config.js'); console.log(JSON.stringify([h.HTTP_RESPONSE_TIMEOUT_MS, c.REQUEST_TIMEOUT_MS, c.MAX_RETRIES]))"],
      { cwd: ROOT, env: { ...process.env, SGBR_HTTP_RESPONSE_TIMEOUT_MS: '', SGBR_TIMEOUT_MS: '', ...env }, encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout);
  };
  const [guard, request, retries] = read({});
  assert.ok(guard > request * (retries + 1), `${guard} ms`);
  assert.ok(guard < 240_000, `${guard} ms`);
  assert.ok(read({ SGBR_TIMEOUT_MS: '400000' })[0] < 240_000, 'a raised request timeout does not lift the guard past 240 s');
});

test('the stdio entry\'s settings never read the HTTP entry\'s env', () => {
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./src/server.js')"],
    { cwd: ROOT, env: { ...process.env, PORT: 'not-a-port', SGBR_HTTP_MAX_INFLIGHT: '0' }, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  assert.doesNotMatch(out.stderr, /PORT|SGBR_HTTP_MAX_INFLIGHT/);
});

test('GET and DELETE on the endpoint are 405, a body over 1 MiB is 413, a compressed body 415', async () => {
  await withServer({}, async (server) => {
    for (const method of ['GET', 'DELETE']) {
      const res = await fetch(server.mcp, { method });
      assert.equal(res.status, 405, method);
      assert.equal(res.headers.get('x-accel-buffering'), 'no');
    }
    // Declared, not sent: the refusal must not wait for the body, and a client still writing
    // one would race the closed socket.
    const big = await new Promise((resolve, reject) => {
      const req = request(server.mcp, {
        method: 'POST',
        headers: { 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': 'tools/list', 'content-type': 'application/json',
          accept: 'application/json, text/event-stream', 'content-length': 1_500_000 },
      }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
      req.setTimeout(5000, () => req.destroy(new Error('no answer within 5 s: the server waits for the body')));
      req.flushHeaders();
    });
    assert.equal(big, 413);
    for (const encoding of ['gzip', 'br']) {
      const res = await modern(server, 'tools/list', {}, undefined, { 'content-encoding': encoding });
      assert.equal(res.status, 415, encoding);
    }
    assert.equal((await modern(server, 'tools/list', {}, undefined, { 'content-encoding': 'identity' })).status, 200);
  });
});

test('a browser\'s GET on the endpoint gets the static page; an MCP client\'s GET is still 405', async () => {
  await withServer({}, async (server) => {
    const browser = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
    const page = await fetch(`${server.mcp}?q=<script>`, { headers: { accept: browser } });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.match(page.headers.get('vary'), /\bAccept\b/);
    const csp = page.headers.get('content-security-policy') ?? '';
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    const html = await page.text();
    assert.doesNotMatch(html, /<script/i);
    assert.match(html, /href="https:\/\/github\.com\/kintopp\/books-as-data#install"/);
    assert.match(html, /<section lang="de">/);
    assert.match(html, /<section lang="en">/);
    for (const accept of ['text/event-stream', 'application/json, text/event-stream', '*/*']) {
      const res = await fetch(server.mcp, { headers: { accept } });
      assert.equal(res.status, 405, accept);
      assert.match(res.headers.get('vary') ?? '', /\bAccept\b/, accept);
    }
    const asPost = await post(server, { 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': 'tools/list', accept: `${browser}, text/event-stream` },
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: ENVELOPE } });
    assert.equal(asPost.status, 200);
    assert.ok(asPost.body?.result?.tools?.length, 'a POST that accepts text/html still reaches the transport');
    assert.match(asPost.headers.get('vary') ?? '', /\bAccept\b/);
  });
});

test('every route answers with nosniff and HSTS', async () => {
  await withServer({}, async (server) => {
    const answers = [
      await fetch(server.mcp, { headers: { accept: 'text/html' } }),
      await fetch(server.mcp),
      await fetch(server.mcp, { method: 'PUT' }),
      await fetch(`${server.url}/health`),
      await fetch(`${server.url}/icon.png`),
      await fetch(`${server.url}/nowhere`),
      await fetch(server.mcp, { headers: { origin: 'https://evil.example' } }),
      await fetch(server.mcp, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': 'tools/list' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: ENVELOPE } }),
      }),
    ];
    for (const res of answers) {
      await res.arrayBuffer();
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', `${res.status} ${res.url}`);
      const hsts = res.headers.get('strict-transport-security') ?? '';
      assert.ok(Number(/max-age=(\d+)/.exec(hsts)?.[1]) >= 365 * 24 * 3600, `${res.status} ${res.url}: ${hsts}`);
      assert.doesNotMatch(hsts, /includeSubDomains/i);
    }
  });
});

test('a slow call is cut at the wall-clock guard, and the server stays healthy', async () => {
  await withServer({ SGBR_HTTP_RESPONSE_TIMEOUT_MS: '300' }, async (server) => {
    const started = Date.now();
    const res = await call(server, 'sgbr_locate_text', locateArgs());
    assert.equal(res.status, 504);
    assert.deepEqual(res.body, { error: 'Request timeout' });
    assert.ok(Date.now() - started < 900, `took ${Date.now() - started} ms`);
    await sleep(1500);
    assert.equal(server.child.exitCode, null, server.stderr());
    assert.equal((await fetch(`${server.url}/health`)).status, 200);
    assert.doesNotMatch(server.stderr(), /ERR_HTTP_HEADERS_SENT|unhandled/);
  }, slow);
});

test('a call cut at the guard stops reaching the backend', async () => {
  const pages = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`text:${i + 1}`, `Seite ${i + 1}`]));
  const backend = await startStubServer(makeRouter({ ocr: pages }), { delayMs: 400 });
  try {
    await withServer({ SGBR_HTTP_RESPONSE_TIMEOUT_MS: '300' }, async (server) => {
      const res = await call(server, 'sgbr_locate_text', { ...locateArgs(), max_pages: 40 });
      assert.equal(res.status, 504);
      // Requests in flight at the guard may still arrive; a scan left running would send a
      // new wave every delayMs until all 40 pages are read.
      await sleep(600);
      const atCut = backend.requests();
      await sleep(1500);
      assert.equal(backend.requests(), atCut, `the scan kept going: ${atCut} → ${backend.requests()} requests`);
      assert.ok(atCut < 40, `${atCut} requests`);
    }, backend);
  } finally {
    await backend.close();
  }
});

test('a 2025 SSE answer commits its headers while the tool is still running', async () => {
  await withServer({}, async (server) => {
    const started = Date.now();
    const res = await fetch(server.mcp, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': LEGACY },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'sgbr_locate_text', arguments: locateArgs() } }),
    });
    assert.ok(Date.now() - started < 800, `headers took ${Date.now() - started} ms`);
    assert.match(res.headers.get('content-type'), /^text\/event-stream/);
    assert.equal(parseBody(await res.text())?.id, 2);
    assert.ok(Date.now() - started >= 1000, 'the tool really waited on the slow backend');
  }, slow);
});

test('a request over the in-flight limit is 503 with Retry-After, and the slot comes back', async () => {
  await withServer({ SGBR_HTTP_MAX_INFLIGHT: '1' }, async (server) => {
    const first = call(server, 'sgbr_locate_text', locateArgs());
    await sleep(250);
    const second = await modern(server, 'tools/list');
    assert.equal(second.status, 503);
    assert.equal(second.headers.get('retry-after'), '5');
    assert.equal((await first).status, 200);
    assert.equal((await modern(server, 'tools/list')).status, 200);
  }, slow);
});

const batchOf = (n, message) => Array.from({ length: n }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, ...message() }));
const locate = () => ({ method: 'tools/call', params: { name: 'sgbr_locate_text', arguments: locateArgs() } });
const guide = () => ({ method: 'tools/call', params: { name: 'sgbr_guide', arguments: {} } });
const send = (server, body) => post(server, { 'mcp-protocol-version': LEGACY }, body);

test('a batch counts each of its calls against the in-flight limit, and gives the slots back', async () => {
  await withServer({ SGBR_HTTP_MAX_INFLIGHT: '3' }, async (server) => {
    const first = send(server, batchOf(2, locate));
    await sleep(250);
    const second = await send(server, batchOf(2, guide));
    assert.equal(second.status, 503);
    assert.equal(second.headers.get('retry-after'), '5');
    assert.equal((await modern(server, 'tools/list')).status, 200, 'the third slot is free');
    assert.equal((await first).status, 200);
    assert.equal((await send(server, batchOf(3, guide))).status, 200);
    assert.equal((await send(server, batchOf(3, guide))).status, 200);
    const logged = server.lines().filter((l) => l.msg === 'batch').map((l) => [l.messages, l.calls, l.ok]);
    assert.deepEqual(logged, [[2, 2, true], [2, 2, false], [3, 3, true], [3, 3, true]]);
  }, slow);
});

test('a batch over the limit is a 400 naming the limit, and none of it runs', async () => {
  await withServer({}, async (server) => {
    const small = await fetch(server.mcp, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': LEGACY },
      body: JSON.stringify(batchOf(8, guide)),
    });
    assert.equal(small.status, 200);
    assert.equal((await small.text()).match(/^data: /gm).length, 8);
    const big = await send(server, batchOf(9, guide));
    assert.equal(big.status, 400);
    assert.equal(big.body.error.code, -32600);
    assert.match(big.body.error.message, /must not exceed 8 messages/);
    await sleep(100);
    assert.equal(server.lines().filter((l) => l.tool).length, 8);
  });
});

// Opens a POST that announces a body and sends one byte of it.
async function stall(server) {
  const socket = connect(Number(new URL(server.url).port), '127.0.0.1');
  let answer = '';
  socket.on('data', (d) => { answer += d; });
  socket.on('error', () => {});
  const closed = once(socket, 'close').then(() => answer);
  await once(socket, 'connect');
  socket.write('POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n'
    + 'Accept: application/json, text/event-stream\r\nContent-Length: 500\r\n\r\n{');
  return { socket, closed };
}

test('requests whose body never arrives keep nobody out, and are cut', async () => {
  // The body limit never exceeds the response limit, which is how the test shortens it.
  await withServer({ SGBR_HTTP_MAX_INFLIGHT: '2', SGBR_HTTP_RESPONSE_TIMEOUT_MS: '1000' }, async (server) => {
    const stalled = await Promise.all(Array.from({ length: 4 }, () => stall(server)));
    await sleep(200);
    assert.equal((await modern(server, 'tools/list')).status, 200);
    for (const { closed } of stalled) assert.match(await closed, /^HTTP\/1\.1 408 /);
    assert.equal((await modern(server, 'tools/list')).status, 200);
    assert.doesNotMatch(server.stderr(), /unhandled|request failed/);
  });
});

test('a client that drops its request gives its slot back', async () => {
  await withServer({ SGBR_HTTP_MAX_INFLIGHT: '1' }, async (server) => {
    const { socket, closed } = await stall(server);
    socket.destroy();
    await closed;
    const dropped = new AbortController();
    const pending = fetch(server.mcp, {
      method: 'POST',
      signal: dropped.signal,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': LEGACY },
      body: JSON.stringify(batchOf(1, locate)),
    }).then((res) => res.text()).catch(() => {});
    await sleep(250);
    dropped.abort();
    await pending;
    await sleep(100);
    assert.equal((await modern(server, 'tools/list')).status, 200);
  }, slow);
});

test('every call is logged with a level, its input and a failure\'s message', async () => {
  await withServer({}, async (server) => {
    await call(server, 'sgbr_locate_text', { ...locateArgs(), scan_id: 'MARKERSCAN-0001' });
    // A wrapped query is refused by the handler.
    const refused = await call(server, 'sgbr_search', { query: '(markerquery)' });
    assert.equal(refused.body?.result?.isError, true, JSON.stringify(refused.body));
    await call(server, 'sgbr_get_record', { id: 'markerid-0000' });
    // Rejected by the SDK before any handler runs, so no tool line is written for them.
    await call(server, 'sgbr_search', { query: 'markerschema', markerkey: 1 });
    await call(server, 'markertool', { query: 'markerunknown' });
    await sleep(100);
    const calls = server.lines().filter((l) => l.tool);
    assert.deepEqual(calls.map((l) => [l.tool, l.ok, l.level, l.error_type]),
      [['sgbr_locate_text', true, 'info', undefined], ['sgbr_search', false, 'warn', 'ToolError'],
        ['sgbr_get_record', false, 'warn', 'ToolError']]);
    for (const l of calls) assert.equal(typeof l.ms, 'number');
    assert.equal(calls[0].input.scan_id, 'MARKERSCAN-0001');
    // The input is logged after schema parsing, so defaults are filled in.
    assert.equal(calls[1].input.query, '(markerquery)');
    assert.equal(calls[1].input.page_size, 10);
    assert.match(calls[2].error, /markerid-0000/);
    assert.doesNotMatch(server.stderr(), /markerschema|markerkey|markertool|markerunknown/);
    for (const l of server.lines()) assert.ok(l.level, JSON.stringify(l));
  });
});

test('the log names the client: per call on 2026, once per initialize on 2025', async () => {
  await withServer({}, async (server) => {
    const long = 'x'.repeat(5000);
    // Extensions take any key; the SDK drops capability names it does not know.
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`io.example/ext${i}`, {}]));
    // By hand: modern() always sends the standard envelope.
    const rich = await post(server, { 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': 'tools/call', 'mcp-name': 'sgbr_guide' },
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'sgbr_guide', arguments: {},
        _meta: { ...ENVELOPE, 'io.modelcontextprotocol/clientCapabilities': { sampling: {}, extensions: { 'io.example/ui': {} } } } } });
    assert.equal(rich.status, 200);
    const longCall = await post(server, { 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': 'tools/call', 'mcp-name': 'sgbr_guide' },
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'sgbr_guide', arguments: {}, _meta: { ...ENVELOPE, 'io.modelcontextprotocol/clientInfo': { name: long, version: long } } } });
    assert.equal(longCall.status, 200);
    await modern(server, 'tools/list');
    const init = await legacy(server, 'initialize', { protocolVersion: LEGACY, clientInfo: { name: 'legacy-client', version: '9.1' },
      capabilities: { elicitation: {}, roots: {}, extensions: { [long]: {}, ...many } } });
    assert.equal(init.status, 200);
    // Hand-built: legacy() gives every message an id, and a notification has none.
    assert.equal((await post(server, { 'mcp-protocol-version': LEGACY }, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
    await legacy(server, 'tools/call', { name: 'sgbr_guide', arguments: {} });
    await sleep(100);
    const calls = server.lines().filter((l) => l.tool === 'sgbr_guide');
    assert.equal(calls.length, 3);
    assert.deepEqual([calls[0].client, calls[0].client_version, calls[0].protocol], ['ub-sgbr-test', '0.0.0', MODERN_VERSION]);
    assert.deepEqual([calls[0].capabilities, calls[0].extensions], [['sampling', 'extensions'], ['io.example/ui']]);
    assert.equal(calls[1].capabilities, undefined, 'an empty capability set is left out');
    assert.ok(calls[1].client.length <= 100 && calls[1].client_version.length <= 100);
    assert.doesNotMatch(server.stderr(), /x{101}/);
    assert.equal(calls[2].client, undefined, 'a stateless 2025 call carries no client');
    const inits = server.lines().filter((l) => l.msg === 'initialize');
    assert.equal(inits.length, 1, JSON.stringify(inits));
    assert.equal(inits[0].level, 'info');
    assert.deepEqual([inits[0].client, inits[0].client_version, inits[0].protocol], ['legacy-client', '9.1', LEGACY]);
    assert.ok(inits[0].capabilities.includes('elicitation') && inits[0].capabilities.includes('roots'), JSON.stringify(inits[0]));
    assert.equal(inits[0].extensions.length, 20);
    assert.equal(inits[0].extensions[0], 'x'.repeat(100));
  });
});

test('SIGTERM lets a call in flight finish, then exits 0', async () => {
  const server = await boot({}, slow);
  try {
    const pending = call(server, 'sgbr_locate_text', locateArgs());
    await sleep(250);
    server.child.kill('SIGTERM');
    assert.equal((await pending).status, 200);
    assert.equal(await server.exited, 0);
  } finally {
    await server.stop();
  }
});
