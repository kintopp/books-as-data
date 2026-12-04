# Books As Data MCP Server

[![MCP Protocol](https://img.shields.io/badge/MCP_Protocol-2026--07--28-blue?logo=data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0id2hpdGUiPjxjaXJjbGUgY3g9IjEyIiBjeT0iMTIiIHI9IjEwIiBmaWxsPSJub25lIiBzdHJva2U9IndoaXRlIiBzdHJva2Utd2lkdGg9IjIiLz48Y2lyY2xlIGN4PSIxMiIgY3k9IjEyIiByPSIzIi8+PC9zdmc+)](https://modelcontextprotocol.io/specification/2026-07-28) [![MCP SDK](https://img.shields.io/badge/MCP_SDK-v2.4.0-blue?logo=npm&logoColor=white)](https://www.npmjs.com/package/@modelcontextprotocol/server)

A pilot [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server for AI-assisted natural language search and exploration of the [*Books as Data*](https://books-as-data.ch/en) platform with digitized prints (1700-1900) from the collections of [UB Bern](https://www.ub.unibe.ch/), [UB Basel](https://ub.unibas.ch/de/), [ZHB Luzern](https://www.zhbluzern.ch/theke/sempacherstrasse) and [ZB Zürich](https://www.zb.uzh.ch/).

> This MCP server was developed by the [Research and Infrastructure Support](https://rise.unibas.ch/en/) (RISE) group at the University of Basel. We are particularly interested in exploring the research opportunities, methodological risks, and technical challenges posed by retrieving and analysing data with LLMs. If you would like to collaborate with us in this area, please [get in touch](mailto:rise@unibas.ch).

## Research Scenarios

The sample [research-scenarios](docs/research-scenarios.md) are multilingual prompts designed to test/demo the MCP server's capabilities, plus one example that draws on the CLI client. Alongside each prompt is a `demo` link to a previously saved response generated in Claude which you can review to see how well the server works in practice.

## Install

### Hosted

The easiest way to start is to install the Books as Data plugin. It adds the hosted version of the server as a connector. The server needs no account or sign-in information. Note: If you are on a free subscription plan, the use of any MCP server will consume your free usage quickly.

**Claude** ([claude.ai](https://claude.ai), or the Claude [desktop app](https://claude.com/download)): *// recommended* 

1. Download [`books-as-data-claude.zip`](https://github.com/kintopp/books-as-data/raw/refs/heads/main/plugin/books-as-data-claude.zip). Do not unzip it.
2. In Claude, go to *Settings* → _Plugins_ → *Browse plugins* (scroll down to the bottom) → *Add* → _Upload plugin_ and choose the file.
3. Open the plugin, go to its _Connectors_ tab, and add the "Books-as-Data" connector.
4. If you like, set the permissions for its tools in _Customize_ → _Connectors_, for example to "Always allow".
5. To use it, start a new chat and select the plugin via the + symbol, or mention "Books as Data" at the start of the prompt. Claude asks for permission the first time each tool is used. All tools are read only.

A free Claude account allows only one custom connector. To make room for it, you will need to remove (not just disable) any existing custom connector in _Customize_ → _Connectors_ first. Anthropic's [plugin instructions](https://claude.com/docs/plugins/overview#install-a-plugin) provides more details. If you added Books as Data as a custom connector before, remove it before you install the plugin, so the assistant does not see the tools twice. 

**ChatGPT** ([desktop app](https://chatgpt.com/download/) – not chatgpt.com):

1. Download [`books-as-data-chatgpt.zip`](https://github.com/kintopp/books-as-data/raw/refs/heads/main/plugin/books-as-data-chatgpt.zip). Do not unzip it.
2. In the ChatGPT desktop app, go to _Settings_ → _Plugins_ → _Add_ and *Upload plugin archive*. Select and *Add* the plugin.
3. Next select, *Install plugin*. After this the plugin is available. 
4. To use it, create a new chat, switch to ChatGPT 'Work' mode or Codex, and select the plugin via the + symbol. Else, type "@Books as Data" at the start of the prompt. ChatGPT asks for permission the first time each tool is used. All tools are read only.

**Google Antigravity** ([Antigravity](https://antigravity.google) app):

1. Download [`books-as-data-antigravity.zip`](https://github.com/kintopp/books-as-data/raw/refs/heads/main/plugin/books-as-data-antigravity.zip). Do not unzip it.
2. In Antigravity, go to _Customizations_ → _Installed_ → _+ Create_. This opens a new conversation with a prompt that starts with the _plugin_ skill, followed by "Create a plugin that ...".
3. Keep the _plugin_ skill. Replace "Create a plugin that ..." with "Install the attached Books as Data plugin", attach the zip file to the prompt, and send it.
4. Antigravity installs the plugin. This can take a minute, and Antigravity may ask for permission to write to its plugins folder. Allow it.
5. To use it, start a new conversation and mention "Books as Data" at the start of the prompt. Antigravity asks for permission the first time each tool is used. All tools are read only.

To update the plugin, install the new zip the same way. Advanced users can also unzip the file into a folder named `books-as-data` and move it into `~/.gemini/config/plugins/`, or install that folder with `agy plugin install <path>`.

**Other AI clients:** add the hosted server as a remote MCP server (or "custom connector") with this URL, and leave the authentication settings empty:

```
https://books-as-data-test.up.railway.app/mcp
```
For example, the free version of [Mistral's Vibe](https://chat.mistral.ai) has excellent support for MCP servers, including components like interactive image viewers. To make sure the assistant uses the server, mention "Books as Data" at the start of a new conversation. Most clients ask for permission the first time each tool is used. All tools are read only.

### Local

Requirements: Node.js ≥ 24.22.1 < 25 (no native dependencies).

```bash
git clone https://github.com/kintopp/books-as-data.git
cd books-as-data
npm install
```

The MCP client (e.g. Claude Desktop, OpenAI Codex) starts the server itself, on demand, once it's registered as shown below. `npm install` is still required — it fetches the two runtime dependencies and checks the Node version against the `engines` range. To verify the install without a client, run `npm test`. Note that currently (October, 2026) Mistral Vibe can't use a locally hosted MCP server.

#### Register with an MCP client

Point the MCP client at the entry file, using **absolute paths** for both `command` and the script:

```jsonc
{
  "mcpServers": {
    "books-as-data": {
      "command": "/absolute/path/to/bin/node",
      "args": ["/absolute/path/to/books-as-data/src/index.js"]
    }
  }
}
```

On **Windows**, with doubled backslashes which JSON requires in every path:

```jsonc
{
  "mcpServers": {
    "books-as-data": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\path\\to\\books-as-data\\src\\index.js"]
    }
  }
}
```

For Claude Desktop, the config file is `claude_desktop_config.json` in `~/Library/Application Support/Claude/` (macOS) or `%APPDATA%\Claude\` (Windows). After editing it, fully quit and restart Claude Desktop — on Windows that means exiting from the system-tray icon.

For the ChatGPT desktop app, the MCP configuration file is `~/.codex/config.toml` on macOS or `%USERPROFILE%\.codex\config.toml` on Windows. The app shares this configuration with the Codex CLI and IDE extension. The format is TOML, not JSON: translate the snippets above into a `[mcp_servers.books-as-data]` table with `command = "…"` and `args = […]` keys.

No credentials are needed — the server queries the GraphQL API anonymously (the API is open; the default endpoints are the public `books-as-data.ch` production services the website itself uses). Optionally set `SGBR_ACCESS_TOKEN` to reach ACL-restricted records; see [Configuration](#configuration-env-vars).

#### Claude Desktop bundle (`.mcpb`)

For a one-click install with [Claude Desktop](https://claude.com/download) (macOS, Windows or Linux), build the bundle (the `mcpb` CLI is a devDependency, installed by `npm ci` — no global install needed). The bundle runs on Claude Desktop's own bundled Node 24 and needs no manual config-file editing:

```bash
npm ci
npm run build:mcpb     # → dist/books-as-data.mcpb — open it with Claude Desktop
```

The install dialog offers an optional access token plus four optional endpoint overrides (GraphQL / full-text / IIIF image / OCR mediaserver), so an installed bundle can be repointed without a rebuild when the backend moves hosts. A pre-built `.mcpb` installer is attached to the [latest GitHub release](https://github.com/kintopp/books-as-data/releases/latest).

## Tools

All ten tools are read-only and return both a human-readable summary (`content[].text`) and structured data (`structuredContent`). A typical flow: search → refine with facets/autocomplete → open a record → read its full text or inspect a page image.

| Tool | What it does |
|---|---|
| [`sgbr_search`](docs/tools.md#sgbr_search) | Full-text / faceted search over the ~1.07M-record corpus, relevance-ranked by default or sorted by publication year or title; narrow by library, language, genre, object type / foldouts, a year range, and more. Returns compact records, each with an `id` for follow-up — plus keyword-in-context snippets from the OCR text when the query matches a scanned item's body. |
| [`sgbr_get_record`](docs/tools.md#sgbr_get_record) | Full detail for one record `id`: bibliography, a ready-to-use CSL-JSON citation, IIIF manifest, full-text links, a shareable viewer URL, and GND/GeoNames authorities. |
| [`sgbr_facet_values`](docs/tools.md#sgbr_facet_values) | Breaks a query down by one dimension with record counts (per library, language, year, author, genre, topic, object type, foldout category, …), plus each dimension's enrichment coverage. |
| [`sgbr_facet_breakdown`](docs/tools.md#sgbr_facet_breakdown) | Cross-tabulates two dimensions in one call (e.g. language × genre), returning an exact N×M grid of record counts — auto-discovers each axis' top values, then prices every cell exactly with batched `stats` calls. |
| [`sgbr_get_fulltext`](docs/tools.md#sgbr_get_fulltext) | Retrieves the OCR full text of a scanned item, paged one character-window at a time (whole books are large) — or just a span of scan pages (`page_from`/`page_to`), e.g. the page `sgbr_locate_text` found. |
| [`sgbr_inspect_image`](docs/tools.md#sgbr_inspect_image) | Fetches one bounded page image (cover, map, fold-out plate, illustration, music notation) as JPEG bytes for the model's own visual analysis — the visual complement to the OCR text. One page per call, size-capped, whole page or a percent-region crop. |
| [`sgbr_autocomplete`](docs/tools.md#sgbr_autocomplete) | Type-ahead title / author / subject suggestions to turn a partial term into search phrases for `sgbr_search`. |
| [`sgbr_get_page_ocr`](docs/tools.md#sgbr_get_page_ocr) | Fetches one page's OCR text plus its layout regions (block / line / word boxes) from IIIF hOCR, each with pixel `bbox_px` and a percent `region_pct` that feeds straight into `sgbr_inspect_image` to crop and visually verify that exact spot. |
| [`sgbr_locate_text`](docs/tools.md#sgbr_locate_text) | Finds which page(s) of a scanned book contain a phrase, in one scan volume — asking the platform's IIIF content search first and falling back to a page-by-page scan of the normalised OCR — returning a page, a context snippet, and line/word regions (`bbox_px` + `region_pct`) per hit; also lists sibling volumes for multivolume works. |
| [`sgbr_guide`](docs/tools.md#sgbr_guide) | Serves the research guidance for the other tools, one topic per call, e.g. the collection, query-syntax traps, historic spelling, OCR, facets, citing pages, fold-out plates. A model reads it before its first search. |

See [tool descriptions and parameters](docs/tools.md) for the description of each individual tool and its full parameter list.

## Skill file

The technical and research guidance (i.e. which tool to choose for a given question type, how to combine searches, important metadata distinctions, and known limitations) needed by the LLM to make best use of the MCP server is provided to the LLM by the `sgbr_guide`, so every client always receives the current version. 

## Architecture overview

```mermaid
flowchart TD
    A["LLM / MCP Client"] --> B["stdio JSON-RPC"]
    B --> C["src/index.js<br/>serveStdio"]
    C --> D["src/server.js<br/>createServer + register tools"]
    A --> B2["Streamable HTTP<br/>/mcp"]
    B2 --> C2["src/http.js<br/>stateless, anonymous"]
    C2 --> D

    D --> T1["sgbr_search"]
    D --> T2["sgbr_get_record"]
    D --> T3["sgbr_facet_values"]
    D --> T4["sgbr_facet_breakdown"]
    D --> T5["sgbr_get_fulltext"]
    D --> T6["sgbr_autocomplete"]
    D --> T7["sgbr_inspect_image"]
    D --> T8["sgbr_get_page_ocr"]
    D --> T9["sgbr_locate_text"]
    D --> T10["sgbr_guide"]

    T1 --> W["withTool<br/>errors, logging, result shape"]
    T2 --> W
    T3 --> W
    T4 --> W
    T5 --> W
    T6 --> W
    T7 --> W
    T8 --> W
    T9 --> W
    T10 --> W

    W -->|"sgbr_guide — no backend"| GD["src/guide.md<br/>one section per topic"]
    GD --> O
    W --> S["Search compiler<br/>query args, fields, filters, facets"]
    S --> G["GraphQL operations"]
    W -->|"get(id) — no compiled variables"| G
    G --> GC["GraphQL client<br/>cache, auth fingerprint"]
    GC -. "fetchWithRetry" .-> RDV["RDV GraphQL API"]

    GC --> R["Record / facet / autocomplete shapers"]
    R --> O["content text + structuredContent"]

    W --> RES["id -> scan_id resolver"]
    RES -->|"record lookup"| GC
    RES --> FT["Fulltext REST client<br/>cache"]
    FT -. "fetchWithRetry" .-> OCR["OCR fulltext service"]
    FT --> FS["Fulltext shaper"]
    FS --> O

    RES --> IMG["IIIF image client<br/>cache"]
    IMG -. "fetchWithRetry" .-> IIIF["IIIF image service"]
    IMG --> IS["Image shaper"]
    IS --> O

    RES --> OA["OCR asset client<br/>hOCR + text, cache"]
    OA -. "fetchWithRetry" .-> MED["OCR asset service<br/>(hOCR / text)"]
    OA --> OS["Page-OCR / locate shapers"]
    OA -->|"page spans"| FS
    OS --> O

    RES --> CS["IIIF Content Search client<br/>byte cap, cache"]
    CS -. "fetchWithRetry" .-> CSS["IIIF Content Search service"]
    CS --> OS

    RES --> COL["IIIF Collection client<br/>anonymous, cache"]
    COL -. "fetchWithRetry" .-> MAN["IIIF manifest service"]
    COL --> OS

    O --> A

    classDef client fill:#eef2ff,stroke:#4f46e5,color:#111827;
    classDef server fill:#ecfeff,stroke:#0891b2,color:#111827;
    classDef tools fill:#fef3c7,stroke:#d97706,color:#111827;
    classDef wrapper fill:#f3e8ff,stroke:#9333ea,color:#111827;
    classDef graphql fill:#dcfce7,stroke:#16a34a,color:#111827;
    classDef scan fill:#ffe4e6,stroke:#e11d48,color:#111827;
    classDef shaper fill:#f1f5f9,stroke:#475569,color:#111827;
    classDef backend fill:#e5e7eb,stroke:#374151,color:#111827;

    class A,B,B2 client;
    class C,C2,D server;
    class T1,T2,T3,T4,T5,T6,T7,T8,T9,T10 tools;
    class GD shaper;
    class W,O wrapper;
    class S,G,GC graphql;
    class RES,FT,IMG,OA,CS,COL scan;
    class R,FS,IS,OS shaper;
    class RDV,OCR,IIIF,MED,CSS,MAN backend;
```

## CLI

`scripts/cli.mjs` (bin `bbad`) is a headless command-line client for a curated ten-verb subset of the MCP tools — useful for quick queries, piping into `jq`, and scripted checks. It's an MCP **client**, not a second implementation: it spawns the server over stdio and calls the same tools an LLM would, so a CLI query and an LLM query return identical results. stdout is pure JSONL; counts, warnings and note: lines go to stderr. The notes restate any caveat a tool reports (e.g. a capped or truncated result), so a partial result is never piped on as a complete one; --quiet suppresses them.

The examples below use `npm run cli --`, which works in a fresh checkout with nothing else installed. To invoke it as `bbad` put the bin on your PATH with `npm link` from the checkout; both run the same script.

```bash
npm run cli -- search "Basel" --max 5 --fields id,title,date
npm run cli -- facets language --query Basel --table
npm run cli -- get id991104550959705501_UBBS-00173645
npm run cli -- crosstab language --breakdown genre --query Basel --json
npm run cli -- locate "Beschäftigungen" --scan_id ZBZ-00057370 --level line

bbad search "Basel" --max 5 --fields id,title,date   # the same call, after `npm link`
```

Ten verbs: `search`, `get`, `facets`, `fulltext`, `comp` (autocomplete), `inspect` (page image), `crosstab` (facet breakdown), `pageocr` (per-page OCR text + layout regions), `locate` (find which page(s) contain a phrase), and `guide` (a topic of the research guidance). Each command's parameters are documented by its own `--help`, generated live from the tool's own schema:

```bash
npm run cli -- --help          # verbs and global flags
npm run cli -- search --help   # parameters for one verb
```

`crosstab`'s result is a nested grid (`rows[].cells[]`), not a flat list, so `--json` (the full `structuredContent`) is the authoritative output; default (JSONL) output emits one `rows[]` object — with its own `cells[]` array — per line, and `--table` remains only a rough preview (nested `cells` stringify and truncate under the existing renderer).

## Configuration (env vars)

| Var | Default | Purpose |
|---|---|---|
| `SGBR_GRAPHQL_ENDPOINT` | `https://books-as-data.ch/query/graphql` | RDV GraphQL API (search, records, facets). Its host also serves the IIIF Content Search `sgbr_locate_text` asks first, and the records' bulk zip links. |
| `SGBR_FULLTEXT_ENDPOINT` | `https://books-as-data.ch/gbooksapi/v1/swissgbooks_api` | REST OCR full-text base (`sgbr_get_fulltext`). |
| `SGBR_IMAGE_ENDPOINT` | `https://books-as-data.ch/media/iiif/3` | IIIF Image API base for page images (`sgbr_inspect_image`). |
| `SGBR_OCR_ENDPOINT` | `https://books-as-data.ch/media` | Base URL serving the per-page OCR assets (hOCR/text) for `sgbr_get_page_ocr` / `sgbr_locate_text` and `sgbr_get_fulltext`'s page spans — the mediaserver base (without `SGBR_IMAGE_ENDPOINT`'s `/iiif/3` segment), overridable separately so it can move independently of the image base. |
| `SGBR_FRONTEND_URL` | current portal (`https://books-as-data.ch`) | Front-end base for the `viewer_url` returned by `sgbr_get_record`, `sgbr_inspect_image`, and the page-OCR/locate tools (`{base}/en/detail/{id}`). |
| `SGBR_ACCESS_TOKEN` | _(unset)_ | Optional OIDC bearer token → `Authorization` header, to reach ACL-restricted records. Leave unset for anonymous/public access (the default). |
| `SGBR_TIMEOUT_MS` | `30000` | Per-request timeout. |
| `SGBR_RESULT_CHAR_CEILING` | `150000` | Per-result size budget. |
| `SGBR_ENTRY_POINT` | `stdio` | Entry-point tag in the outbound `User-Agent` (`ub-sgbr-mcp/<version> (<entry>)`), so the library can attribute this server's traffic. The Desktop bundle sets `mcpb` and `bbad` sets `cli`; you normally leave it alone. |
| `SGBR_LOG` | off | `1` writes one JSON line per tool call to stderr (tool, latency, success, input). |

To host your own instance, run `npm run serve`, which serves stateless Streamable HTTP from `src/http.js`. [docs/deploy.md](docs/deploy.md) describes the setup, the HTTP variables, and the limits.

## Development

```bash
npm start                # serve over stdio manually (waits for an MCP client; Ctrl-C to stop)
npm run serve            # serve over Streamable HTTP at /mcp (anonymous only)
npm run lint             # ESLint (flat config, Node 24)
npm test                 # offline suite: protocol smoke test + unit tests
npm run test:cli         # just the CLI's own offline assertions
npm run test:live        # ALSO run the live tests for the tools (= SGBR_LIVE=1 npm test)
npm run test:pack        # pack → install with --omit=dev → launch both bins (needs the npm registry)
npm run build:mcpb       # build the Claude Desktop bundle → dist/books-as-data.mcpb
npm run build:skill      # sync SKILL.md's version, repack skill/<name>/ → the committed .skill zip + .skill.zip copy + plugin manifest versions
npm run build:docs       # regenerate docs/tools.md's generated blocks from the server
npm run inspector        # open the MCP Inspector against the server
```

The offline suite stubs the backend by construction: run `npm run test:live` before a release and after any backend-host change. Editing `SKILL.md` means running `npm run build:skill` and committing the result (`SKILL.md`, `.skill` and its `.skill.zip` copy, and the plugin manifests) — nothing else regenerates them, and `test/skill.test.js` fails if they disagree.

CI (GitHub Actions, `.github/workflows/ci.yml`) runs two jobs on Node 24. **`build`** does `npm ci`, `npm run lint`, the offline `npm test`, and `npm run build:mcpb`. **`pack`** does `npm run test:pack`, which packs the tarball, installs it into a temp dir with `--omit=dev`, and launches both shipped bins for real — kept a separate job because it must reach the npm registry, which the offline suite deliberately avoids. The live tests (`SGBR_LIVE=1`) hit the public production APIs and are intentionally not run in CI, pending the library's policy on MCP access to its endpoints.

```
src/
  index.js            entry — serveStdio(createServer)
  http.js             entry — stateless Streamable HTTP (not in the .mcpb bundle)
  http-config.js      the HTTP entry's own settings (port, limits)
  server.js           McpServer factory + tool registration
  config.js           endpoint, view, field maps, budgets
  guide.md            the research guidance sgbr_guide serves, one ## per topic
  graphql/            client.js (errors[] parsing + LRU/TTL response cache),
                      operations.js (the query documents)
  fulltext/client.js  REST OCR fetch (normalize, cached)
  image/client.js     IIIF page-image fetch (cached bytes)
  ocr/client.js       per-page OCR asset fetch — hOCR + text (cached)
  contentsearch/client.js  IIIF Content Search fetch — byte-capped, cached
                      (sgbr_locate_text's first engine)
  collection/client.js  IIIF Collection manifest fetch — anonymous, cached
                      (multivolume sibling enumeration)
  search/compiler.js  high-level args → GraphQL variables (search + facet)
  lib/                shapers: record.js (compact search hits), detail.js
                      (full record + citation/IIIF/authorities), facet.js,
                      facet_breakdown.js (cross-tab grid), fulltext.js
                      (windowing), autocomplete.js, image.js (IIIF URL +
                      response shaping), ocr.js (hOCR → layout regions + asset
                      URLs), locate.js (normalize/match + locate shaping);
                      plumbing: http.js (the one fetch/timeout/retry loop every
                      client shares), tool.js (withTool handler wrapper),
                      resolve.js (id → scan_id resolution), cache.js
                      (LRU+TTL+dedup), auth.js (bearer token seam), errors.js,
                      warnings.js (query-misuse hints), vision.js (image
                      delivery-size solver), progress.js (progress
                      notifications), guide.js (splits guide.md into
                      topics), origin.js (the HTTP entry's Origin/Host
                      checks), async.js, prune.js, applied.js
  tools/              search.js, get_record.js, facet_values.js,
                      facet_breakdown.js, get_fulltext.js, autocomplete.js,
                      inspect_image.js, get_page_ocr.js, locate_text.js,
                      guide.js, filter-schema.js (shared filters schema)
test/                smoke.test.js (real stdio server) + offline unit tests
                      (compiler, record, facet, config, clients, …)
```

## Citation

If you use the Books as Data MCP server in your research, please cite it as follows:

**APA (7th ed.)**

> Bosse, A. (2026). *Books as Data MCP Server* (Version 0.32.0) [Software]. Research and Infrastructure Support (RISE), University of Basel. https://github.com/kintopp/books-as-data

**BibTeX**
```bibtex
@software{bosse_2026_books_as_data_mcp,
  author    = {Bosse, Arno},
  title     = {{Books as Data MCP Server}},
  year      = {2026},
  version   = {0.32.0},
  publisher = {Research and Infrastructure Support (RISE), University of Basel},
  url       = {https://github.com/kintopp/books-as-data},
  orcid     = {0000-0003-3681-1289},
  note      = {Developed with Claude Code (Anthropic, \url{https://www.anthropic.com})}
}
```

Cite the books and pages you report separately, as records of the [*Books as Data*](https://books-as-data.ch/en) platform. The platform asks that publications refer to its website or embed material through IIIF. `sgbr_get_record` returns a ready-to-use CSL-JSON citation, a viewer URL and the IIIF manifest for each record.

## License

[MIT](./LICENSE) © 2026 University of Basel. The licence covers the code, not the Books as Data records, scans and full texts it queries.

Those are governed by the platform's [Terms of Use](https://books-as-data.ch/en/terms-of-use) and by the rights statement each record carries:

- The scans and OCR texts from the collaboration with Google Books are under a contractual embargo and carry the rights statement [No Copyright – Non-Commercial Use Only](https://rightsstatements.org/page/NoC-NC/1.0/). During the embargo, the terms prohibit commercial use (academic publications excepted, if Google's images are not their main or sole content) and any redistribution, in whole or in part, including through public repositories or aggregators. The end of the embargo is noted on each digitised item.
- Material from e-rara is marked with the [Public Domain Mark](https://creativecommons.org/publicdomain/mark/1.0/) and may be used without restriction.
- Material from the Bavarian State Library and the Austrian National Library, integrated through IIIF, is subject to similar restrictions; its terms are linked from each item.

For larger quantities of material for non-commercial research, the platform asks you to contact info@books-as-data.ch.
