# Packaging and builds

Extends the root `CLAUDE.md`: the `.mcpb` bundle, dependency overrides, the version, the
skill zip and the plugin zips.

`manifest.json` (MCPB v0.3; the tools + five user_config entries — the
sensitive `access_token` and four endpoint overrides, each mapped to its `SGBR_*`
env var) is the source of truth for the Claude Desktop bundle.
`npm run build:mcpb` (`scripts/build-mcpb.mjs`) stages `src/`, the plugins'
`assets/logo.png` at the manifest's `icon` path, and a **production-only** `npm ci --omit=dev --omit=optional` into a temp dir and packs it
→ `dist/books-as-data.mcpb`
(fat, ~2.7 MB, no devDeps; the repo's own `node_modules` is never touched). The
`mcpb` CLI is a devDependency (`@anthropic-ai/mcpb`, local `node_modules/.bin`
preferred — no global install needed); CI runs the bundle build.
`package.json` pins `"overrides": { "tmp": "^0.2.7" }` to force a patched `tmp` into
the dev-only `@anthropic-ai/mcpb → @inquirer/* → external-editor` chain (which
declares `tmp@^0.0.33`, below the `<=0.2.5` advisory ceiling); `mcpb pack` builds
fine against it. Drop the override once `@anthropic-ai/mcpb` upgrades its
`@inquirer/*` deps past the vulnerable `tmp`.
A second override points `@anthropic-ai/mcpb`'s `zod` at our own (`"$zod"`): it
declares `^3.25.67`, and no zod 3 release has the fix for GHSA-mrhx-c7xc-m3w5. That
crosses a major `mcpb` doesn't declare support for, so after bumping `mcpb` or `zod`
re-run `build:mcpb` and `mcpb validate` a stamped manifest (the repo's own has no
`version`, so it always fails). Drop it once `mcpb` declares zod 4.
**`@modelcontextprotocol/client` is an `optionalDependency`, not a devDependency**
— it is imported only by `scripts/cli.mjs`, which `package.json#files`/`bin` ship
as `bbad`. As a devDependency the bin worked in the checkout and failed with
`ERR_MODULE_NOT_FOUND` in every real install (npm never installs a dependency's
devDependencies); optional means a consumer install resolves it, while the bundle's
`--omit=optional` keeps it (and its `jose`/`eventsource`/`pkce-challenge`/
`cross-spawn` subtree, ~7 MB) out of the Desktop payload — safe precisely because
`PAYLOAD_DIRS` excludes `scripts/`. **`@modelcontextprotocol/node` is optional for
the same reason**: only `src/http.js` imports it, and `build-mcpb.mjs`'s
`PAYLOAD_EXCLUDE` keeps that file out of the bundle. **So no file the bundle ships
may import an optional dep, and the bundle payload must never grow to include
`scripts/` or `src/http.js`** (all enforced, with the shipped-entrypoint import
walk, by `test/packaging.test.js`).
**The version is written once, in `package.json`; bump it with
`npm version <x.y.z> --no-git-tag-version`** (which also rewrites the two
`package-lock.json` copies — a hand edit strands them, and `test/version.test.js`
catches that). `config.js` imports `SERVER_VERSION` from it; `build:mcpb` stamps it
into the staged `manifest.json` (the repo's copy has no `version`) and `build:skill`
into SKILL.md's `metadata.version`, source and zip alike, and into all three plugin manifests — so a bump means re-running
`npm run build:skill` and committing the result. `CITATION.cff` (`version`,
`date-released`) and the README's APA/BibTeX citation are edited by hand on a bump;
`test/version.test.js` checks their version, not the date. `metadata.last_updated` moves on
every content edit, release or not, but not on the version stamp alone. Only spec
fields go at the top level of the frontmatter.

`skill/<name>.skill` (with an identical `.skill.zip` copy) is a **committed** zip of
the `skill/<name>/` folder — the installable form, not a `dist/` output — so
**editing SKILL.md means running
`npm run build:skill` and committing the result** (enforced by
`test/skill.test.js`, which rebuilds and compares bytes). `scripts/build-skill.mjs`
writes the archive by hand rather than shelling out to `zip` so the output is
deterministic **on any machine**: every entry's timestamp comes from SKILL.md's own
`metadata.last_updated` frontmatter, never the clock or an mtime, entries are in byte order with SKILL.md first and
dotfiles skipped, and each is
**stored, not deflated** — DEFLATE output differs between a shared system zlib and
Node's bundled one, so compressing it made the byte comparison fail in CI while
passing locally. So an unchanged rebuild is byte-identical and never dirties the
tree. Nothing else regenerates it.

`plugin/books-as-data/` is the source of the three plugin zips users upload by hand,
built into `plugin/` and committed, so collaborators can download them from the remote
(claude.ai/Desktop: Customize → Plugins → Upload plugin; ChatGPT: personal plugin
upload; Antigravity: attach the zip to a `/plugin` prompt). It is not listed in any
marketplace. It holds Claude files (`.claude-plugin/plugin.json`, `.mcp.json`), Agent
Plugins files (`plugin.json`, `mcp.json`) and Antigravity files
(`.antigravity-plugin/plugin.json`, `mcp_config.json`, `README.md`) side by side, plus
one `assets/logo.png` that every zip carries and every manifest names. All three MCP
configs point at the hosted `/mcp` URL, under the connector key `Books-as-Data`, but `hosted` for Antigravity, which shows it as `books-as-data_hosted`.
Each zip must carry only its own platform's files, at the archive root: Claude refuses
an archive with more than one `plugin.json`, so the Antigravity zip carries its
manifest as the root `plugin.json`. No plugin carries a skill: the server instructions
and the tool descriptions already send the model to `sgbr_guide`, and a skill only adds
an entry to each app's UI (a slash command in Antigravity). `build:skill` writes all
three manifest versions; never edit those by hand. ChatGPT cuts
`shortDescription` off after 57 characters. Installed copies update only when
`version` changes, and the URL is baked in, so a host change needs a release.
