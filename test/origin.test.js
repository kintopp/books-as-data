// The Origin and Host checks of the HTTP endpoint (after skkg-mcp). A wrong allow is a
// DNS-rebinding hole.
//
// How they could fail:
// - an allowlisted name passes as a prefix, a suffix, or with "." read as any character
// - a malformed Origin passes, also with "*"; claude.ai, claude.com, chatgpt.com, openai.com,
//   mistral.ai, a subdomain of one, loopback, a non-web scheme, or "null" is refused
// - MCP_ALLOWED_ORIGINS adds to the defaults instead of replacing them, or a blank value empties them
// - a host that is configured fails with a port or another case; a lookalike or a missing Host
//   passes; RAILWAY_PUBLIC_DOMAIN alone leaves the check off, or loopback is refused once it is on
// - with nothing configured, a loopback bind leaves the check off (DNS rebinding), or another bind
//   turns it on with no name the server could answer to
// - a local run binds beyond loopback, a Railway run binds only loopback (the edge connects from
//   outside the container), or MCP_BIND_HOST is ignored
// - an entry written with a scheme, port, or path is not read as its hostname, so it matches nothing
// - an entry that is no hostname (a "*" inside it, a space, a glob among the hosts) is taken, or
//   breaks without naming the variable and the entry

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedOrigin, parseAllowedOrigins, allowedHosts, isAllowedHost, bindHost } from '../src/lib/origin.js';

const defaults = parseAllowedOrigins(undefined);

const CASES = [
  ['no Origin header', undefined, true],
  ['claude.ai', 'https://claude.ai', true],
  ['claude.com', 'https://claude.com', true],
  ['a subdomain of claude.ai', 'https://workspace.claude.ai', true],
  ['chatgpt.com', 'https://chatgpt.com', true],
  ['a subdomain of chatgpt.com', 'https://www.chatgpt.com', true],
  ['localhost on any port', 'http://localhost:6274', true],
  ['127.0.0.1', 'http://127.0.0.1:5173', true],
  ['IPv6 loopback', 'http://[::1]:3000', true],
  ['a non-web scheme', 'app://desktop-client.example', true],
  ['the literal null of a sandboxed iframe', 'null', true],
  ['a host in capitals', 'https://Claude.AI', true],
  ['an unknown host', 'https://evil.example', false],
  ['an allowlisted name as a prefix', 'https://claude.ai.evil.example', false],
  ['an allowlisted name as a suffix', 'https://evilclaude.ai', false],
  ['a malformed Origin', 'not a url', false],
  ['openai.com', 'https://openai.com', true],
  ['a subdomain of openai.com', 'https://chat.openai.com', true],
  ['Le Chat', 'https://chat.mistral.ai', true],
  ['the Mistral console', 'https://console.mistral.ai', true],
  ['mistral.ai', 'https://mistral.ai', true],
  ['unibas.ch, which is not listed', 'https://unibas.ch', false],
];

for (const [label, origin, expected] of CASES) {
  test(`default origins: ${label} is ${expected ? 'allowed' : 'refused'}`, () => {
    assert.equal(isAllowedOrigin(origin, defaults), expected);
  });
}

test('an unset, empty, or blank MCP_ALLOWED_ORIGINS gives the defaults', () => {
  for (const raw of [undefined, '', '  ']) {
    const list = parseAllowedOrigins(raw);
    assert.equal(isAllowedOrigin('https://claude.ai', list), true, JSON.stringify(raw));
    assert.equal(isAllowedOrigin('https://evil.example', list), false, JSON.stringify(raw));
  }
});

test('a list replaces the defaults and anchors each entry', () => {
  const custom = parseAllowedOrigins('https://foo.example,*.bar.example');
  assert.equal(isAllowedOrigin('https://foo.example', custom), true);
  assert.equal(isAllowedOrigin('https://api.bar.example', custom), true);
  assert.equal(isAllowedOrigin('https://bar.example', custom), false, 'a glob does not match the apex');
  assert.equal(isAllowedOrigin('https://claude.ai', custom), false, 'the defaults are replaced');
  assert.equal(isAllowedOrigin('https://fooXexample', custom), false, '"." is literal');
  assert.equal(isAllowedOrigin('https://foo.example.evil', custom), false);
  assert.equal(isAllowedOrigin('https://evil-foo.example', custom), false);
  assert.equal(isAllowedOrigin('https://api.bar.example.evil', custom), false);
  assert.equal(isAllowedOrigin('http://localhost:3000', custom), true, 'loopback stays allowed');
});

test('"*" allows any web host but still refuses a malformed Origin', () => {
  const any = parseAllowedOrigins('*');
  assert.equal(isAllowedOrigin('https://any-host.example', any), true);
  assert.equal(isAllowedOrigin('not a url', any), false);
});

test('Host: nothing configured and a bind other than loopback turns the check off', () => {
  for (const bind of ['0.0.0.0', '::', '192.168.1.5']) {
    const hosts = allowedHosts(undefined, undefined, bind);
    assert.deepEqual(hosts, [], bind);
    assert.equal(isAllowedHost('anything.example', hosts), true);
    assert.equal(isAllowedHost(undefined, hosts), true);
    assert.deepEqual(allowedHosts(' , ', '  ', bind), []);
  }
});

test('Host: nothing configured and a loopback bind allows only loopback names', () => {
  for (const bind of ['127.0.0.1', 'localhost', '::1']) {
    const hosts = allowedHosts(undefined, undefined, bind);
    assert.equal(isAllowedHost('localhost:3000', hosts), true, bind);
    assert.equal(isAllowedHost('127.0.0.1:3000', hosts), true, bind);
    assert.equal(isAllowedHost('[::1]:3000', hosts), true, bind);
    assert.equal(isAllowedHost('evil.example', hosts), false, bind);
    assert.equal(isAllowedHost('localhost.evil.example', hosts), false, bind);
  }
});

test('bind: loopback when run locally, all interfaces on Railway, MCP_BIND_HOST over both', () => {
  assert.equal(bindHost(undefined, undefined), '127.0.0.1');
  assert.equal(bindHost('', '  '), '127.0.0.1');
  assert.equal(bindHost(undefined, 'books-as-data-test.up.railway.app'), '0.0.0.0');
  assert.equal(bindHost('0.0.0.0', undefined), '0.0.0.0');
  assert.equal(bindHost(' ::1 ', 'books-as-data-test.up.railway.app'), '::1');
});

test('Host: a configured host or the Railway domain turns it on, with loopback allowed', () => {
  for (const hosts of [allowedHosts('mcp.example.org', undefined), allowedHosts(undefined, 'mcp.example.org'),
    allowedHosts('a.example, MCP.example.org', '')]) {
    assert.equal(isAllowedHost('mcp.example.org', hosts), true);
    assert.equal(isAllowedHost('mcp.example.org:8080', hosts), true);
    assert.equal(isAllowedHost('MCP.Example.ORG', hosts), true);
    assert.equal(isAllowedHost('localhost:3000', hosts), true);
    assert.equal(isAllowedHost('127.0.0.1:3000', hosts), true);
    assert.equal(isAllowedHost('evil.org', hosts), false);
    assert.equal(isAllowedHost('mcp.example.org.evil.org', hosts), false);
    assert.equal(isAllowedHost('xmcp.example.org', hosts), false);
    assert.equal(isAllowedHost(undefined, hosts), false);
  }
});

test('an entry with a scheme, port, or path is read as its hostname', () => {
  const origins = parseAllowedOrigins('https://foo.example:8443/, bar.example:3000, https://*.baz.example');
  assert.equal(isAllowedOrigin('https://foo.example', origins), true);
  assert.equal(isAllowedOrigin('https://bar.example', origins), true);
  assert.equal(isAllowedOrigin('https://api.baz.example', origins), true);
  assert.equal(isAllowedOrigin('https://baz.example', origins), false, 'a glob does not match the apex');
  const hosts = allowedHosts('https://mcp.example.org:443/mcp, Other.Example:8080', undefined);
  assert.equal(isAllowedHost('mcp.example.org', hosts), true);
  assert.equal(isAllowedHost('other.example:8080', hosts), true);
  assert.equal(isAllowedHost('example.org', hosts), false);
});

test('an entry that is no hostname is refused, naming the variable and the entry', () => {
  for (const entry of ['foo*.example', 'a.*.example', '*', 'foo bar', 'https://', '.example']) {
    assert.throws(() => parseAllowedOrigins(`claude.ai, ${entry}`),
      (err) => err.message.startsWith(`MCP_ALLOWED_ORIGINS: "${entry}" is not a hostname or a *.host glob.`), entry);
  }
  for (const entry of ['*.example.org', 'foo bar', 'mcp.example.org:port']) {
    assert.throws(() => allowedHosts(`mcp.example.org, ${entry}`, undefined),
      (err) => err.message.startsWith(`MCP_ALLOWED_HOSTS: "${entry}" is not a hostname.`), entry);
  }
  assert.throws(() => allowedHosts(undefined, 'bad host'), /^Error: RAILWAY_PUBLIC_DOMAIN: "bad host"/);
});
