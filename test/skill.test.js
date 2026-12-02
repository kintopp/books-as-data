// skill/<name>.skill is a COMMITTED zip of the skill/<name>/ folder — a second copy
// of files whose first copies sit right next to it, and the only form a user can
// actually install. Nothing else regenerates it, so it silently drifts from its
// source — and a stale copy ships outdated guidance that steers a model into filters
// returning a clean, confident zero.
//
// Same drift class as docs/tools.md quoting the tool descriptions, so it gets the
// same treatment — the folder IS the test's expected value. Fails on a SKILL.md or
// references/ edit that wasn't followed by `npm run build:skill`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { inflateRawSync } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSkillZip, readSkillFiles, SKILL_BUNDLE, SKILL_BUNDLE_ZIP, ENTRY_NAME } from '../scripts/build-skill.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const files = readSkillFiles();
const bundle = readFileSync(join(ROOT, SKILL_BUNDLE));
const skillMd = files.find((f) => f.name === ENTRY_NAME).content;
// Field checks read only this: the same text in the body must not satisfy them.
const front = skillMd.slice(0, skillMd.indexOf('\n---\n'));

test('the .skill bundle is a rebuild of the current skill folder', () => {
  // The builder is deterministic across machines (entry timestamp from the
  // frontmatter, not the clock; entries stored, not deflated — see build-skill.mjs),
  // so "what a rebuild would produce" is a legitimate expected value — and
  // comparing bytes catches a hand-edited archive too, not just a stale one.
  assert.deepEqual(
    bundle,
    buildSkillZip(files),
    `${SKILL_BUNDLE} is stale or hand-modified — run \`npm run build:skill\` and commit the result`,
  );
});

test('the .skill bundle is a readable zip holding the skill folder, SKILL.md first', () => {
  // Independent of the builder: parse the archive the way an installer would, so
  // a bug that made buildSkillZip emit consistent GARBAGE can't satisfy both
  // tests at once.
  const entries = readZip(bundle);
  assert.equal(entries[0]?.name, ENTRY_NAME,
    'a skill installs from a folder, so SKILL.md must sit at <name>/SKILL.md');
  assert.deepEqual(entries, files);
});

test('the .skill.zip is a byte-identical copy of the .skill', () => {
  assert.deepEqual(readFileSync(join(ROOT, SKILL_BUNDLE_ZIP)), bundle,
    `${SKILL_BUNDLE_ZIP} is stale — run \`npm run build:skill\` and commit the result`);
});

test('SKILL.md carries package.json\'s version in its source and bundle', () => {
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const source = readFileSync(join(ROOT, 'skill', 'books-as-data', 'SKILL.md'), 'utf8');
  assert.match(source, new RegExp(`^ {2}version: "${version.replaceAll('.', '\\.')}"$`, 'm'),
    'run `npm run build:skill` and commit the result');
  assert.equal(files.find((f) => f.name === ENTRY_NAME).content, source);
});

// Their values are per-server choices, so only presence and the spec's cap are checked.
test('SKILL.md declares a license and a compatibility of at most 500 characters', () => {
  assert.match(front, /^license: \S/m);
  const compatibility = /^compatibility: (.+)$/m.exec(front)?.[1] ?? '';
  assert.ok(compatibility.length >= 1 && compatibility.length <= 500, `compatibility is ${compatibility.length} characters`);
});

// Hosts reject a skill whose frontmatter has any other top-level key; extra
// fields (version, last_updated) belong under `metadata:` as strings.
test('the bundled SKILL.md frontmatter uses only keys hosts accept', () => {
  const lines = front.split('\n').slice(1);
  const allowed = ['name', 'description', 'license', 'allowed-tools', 'metadata', 'compatibility'];
  for (const l of lines.filter((x) => /^[^\s#]/.test(x))) {
    const key = l.slice(0, l.indexOf(':'));
    assert.ok(allowed.includes(key), `frontmatter key "${key}" is not one of ${allowed.join(', ')}`);
  }
  for (const l of lines.filter((x) => /^\s+\S/.test(x))) {
    assert.match(l, /^\s+[\w-]+: ".*"$/, `metadata value must be a quoted string: ${l.trim()}`);
  }
});

// The guidance lives in src/guide.md alone; an installed skill is never updated by the
// server, so a second copy here could only go stale.
test('SKILL.md points to sgbr_guide and carries no guidance of its own', () => {
  const body = skillMd.slice(front.length);
  assert.match(body, /read the guide with `sgbr_guide`/);
  // openai.yaml only names the skill for ChatGPT; any other file would be guidance.
  assert.deepEqual(files.map((f) => f.name), [ENTRY_NAME, 'books-as-data/agents/openai.yaml'],
    'the skill ships only SKILL.md and agents/openai.yaml');
  assert.ok(body.length < 1500, `the body is ${body.length} characters: guidance belongs in src/guide.md`);
});

test('SKILL.md\'s description is at most 1,024 characters', () => {
  const description = /^description: (.+)$/m.exec(front)?.[1] ?? '';
  assert.ok(description.length >= 1 && description.length <= 1024, `description is ${description.length} characters`);
});

test('a look-alike line in the SKILL.md body never stands in for a frontmatter field', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'skill-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const read = (md) => {
    writeFileSync(join(dir, 'SKILL.md'), md);
    return readSkillFiles(dir);
  };
  const body = '\n  version: "9.9.9"\n  last_updated: "1999-01-01"\n';

  const stamped = read(`---\nname: x\nmetadata:\n  version: "0"\n  last_updated: "2026-01-01"\n---${body}`);
  assert.ok(stamped[0].content.endsWith(`---${body}`), 'the body must survive a stamp unchanged');
  assert.ok(!stamped[0].content.includes('version: "0"'), 'the frontmatter version must be the one stamped');
  assert.equal(readZip(buildSkillZip(stamped))[0].content, stamped[0].content);

  assert.throws(() => read(`---\nname: x\n---${body}`), /metadata\.version/);
  const undated = read(`---\nname: x\nmetadata:\n  version: "0"\n---${body}`);
  assert.throws(() => buildSkillZip(undated), /metadata\.last_updated/);
});

// --- plugin/books-as-data/: what Claude, ChatGPT and Antigravity install ---

const PLUGIN = join(ROOT, 'plugin', 'books-as-data');
const readJson = (...p) => JSON.parse(readFileSync(join(PLUGIN, ...p), 'utf8'));

// The server's instructions and tool descriptions send the model to sgbr_guide; a
// plugin skill would only add a second entry to each app's UI.
test('the plugin carries no skill', () => {
  assert.ok(!existsSync(join(PLUGIN, 'skills')), 'plugin/books-as-data/skills/ must not exist');
});

test('every plugin manifest names the plugin and carries package.json\'s version', () => {
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const claude = readJson('.claude-plugin', 'plugin.json');
  const portable = readJson('plugin.json');
  const antigravity = readJson('.antigravity-plugin', 'plugin.json');
  for (const m of [claude, portable, antigravity]) {
    assert.equal(m.name, 'books-as-data');
    assert.equal(m.version, version, 'run `npm run build:skill` and commit the result');
  }
  assert.equal(claude.displayName, 'Books as Data');
  assert.equal(portable.extensions?.['com.openai']?.interface?.displayName, 'Books as Data');
  assert.equal(portable.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  assert.equal(antigravity.displayName, 'Books as Data');
  assert.equal(antigravity.$schema, 'https://antigravity.google/schemas/v1/plugin.json');
});

test('every manifest shows the bundled logo', () => {
  const paths = [
    readJson('.claude-plugin', 'plugin.json').icon,
    readJson('plugin.json').extensions?.['com.openai']?.interface?.logo,
    readJson('plugin.json').extensions?.['com.openai']?.interface?.composerIcon,
    readJson('.antigravity-plugin', 'plugin.json').logo,
  ];
  for (const p of paths) {
    assert.ok(p, 'a manifest names no logo');
    assert.ok(existsSync(join(PLUGIN, p)), `${p} is missing from the plugin folder`);
  }
});

// Antigravity's Marketplace requires these fields and a bundled logo.
test('the Antigravity manifest is complete enough for its Marketplace', () => {
  const m = readJson('.antigravity-plugin', 'plugin.json');
  for (const key of ['description', 'logo', 'suggestedPrompts', 'author']) assert.ok(m[key], `missing ${key}`);
  assert.ok(m.suggestedPrompts.length <= 3);
  assert.ok(existsSync(join(PLUGIN, m.logo)), `${m.logo} is missing`);
  assert.ok(existsSync(join(PLUGIN, 'README.md')));
});

// Claude reads .mcp.json with type "http"; the Agent Plugins schema behind mcp.json
// calls the same transport "streamable-http" and allows no other server keys.
// The key is the connector's label: Claude shows it as written and ChatGPT capitalises
// its first letter, and neither allows a space, so "Books-as-Data" reads the same on both.
test('every MCP config points at the hosted server', () => {
  const url = 'https://books-as-data-test.up.railway.app/mcp';
  assert.deepEqual(readJson('.mcp.json').mcpServers, { 'Books-as-Data': { type: 'http', url } });
  const portable = readJson('mcp.json');
  assert.equal(portable.$schema, 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json');
  assert.deepEqual(portable.mcpServers, { 'Books-as-Data': { type: 'streamable-http', url } });
  // Antigravity reads only mcp_config.json, takes `serverUrl`, and shows the server as
  // `<plugin>_<key>`, so the key names the server: books-as-data_hosted.
  assert.deepEqual(readJson('mcp_config.json').mcpServers, { hosted: { serverUrl: url } });
});

test('the plugin has no top-level bin/ directory, which claude.ai refuses', () => {
  assert.ok(!existsSync(join(PLUGIN, 'bin')));
});

// ChatGPT otherwise title-cases the skill's name into "Books As Data".
test('the skill gives ChatGPT the display name "Books as Data"', () => {
  const yaml = readFileSync(join(ROOT, 'skill', 'books-as-data', 'agents', 'openai.yaml'), 'utf8');
  assert.match(yaml, /^interface:\n {2}display_name: "Books as Data"$/m);
});

// ChatGPT's skill page keeps line breaks inside a paragraph; Claude joins them.
test('every paragraph and list item of the skill\'s Markdown is one line', () => {
  for (const { name, content } of files.filter((f) => f.name.endsWith('.md'))) {
    const body = name === ENTRY_NAME ? content.slice(content.indexOf('\n---\n', 4) + 5) : content;
    const lines = body.split('\n');
    lines.forEach((line, i) => {
      if (i === 0 || !line.trim() || !lines[i - 1].trim()) return;
      if (/^(#|\||[-*] |\d+\. )/.test(line)) return;
      assert.fail(`${name} wraps a line, run unwrapped: ${line.slice(0, 60)}`);
    });
  }
});

// --- a minimal zip reader (central-directory first, as a real unzip does) -----
// Deliberately hand-rolled rather than shelling out to `unzip`: the offline suite
// must not depend on a system binary being present.
function readZip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.notEqual(eocd, -1, 'no end-of-central-directory record — not a zip');
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);

  const entries = [];
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(at), 0x02014b50, `bad central directory header at entry ${i}`);
    const method = buf.readUInt16LE(at + 10);
    const compressedSize = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const localAt = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);

    assert.equal(buf.readUInt32LE(localAt), 0x04034b50, `bad local header for "${name}"`);
    const dataAt = localAt + 30 + buf.readUInt16LE(localAt + 26) + buf.readUInt16LE(localAt + 28);
    const data = buf.subarray(dataAt, dataAt + compressedSize);
    assert.ok(method === 0 || method === 8, `unexpected compression method ${method} for "${name}"`);
    entries.push({
      name,
      content: (method === 8 ? inflateRawSync(data) : data).toString('utf8'),
    });

    at += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
