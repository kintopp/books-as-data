# Books As Data MCP Server

[![MCP Protocol](https://img.shields.io/badge/MCP_Protocol-2026--07--28-blue?logo=data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0id2hpdGUiPjxjaXJjbGUgY3g9IjEyIiBjeT0iMTIiIHI9IjEwIiBmaWxsPSJub25lIiBzdHJva2U9IndoaXRlIiBzdHJva2Utd2lkdGg9IjIiLz48Y2lyY2xlIGN4PSIxMiIgY3k9IjEyIiByPSIzIi8+PC9zdmc+)](https://modelcontextprotocol.io/specification/2026-07-28) [![MCP SDK](https://img.shields.io/badge/MCP_SDK-v2.4.0-blue?logo=npm&logoColor=white)](https://www.npmjs.com/package/@modelcontextprotocol/server)

A pilot [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server for AI-assisted natural language search and exploration of the [*Books as Data*](https://books-as-data.ch/en) platform with digitized prints (1700-1900) from the collections of [UB Bern](https://www.ub.unibe.ch/), [UB Basel](https://ub.unibas.ch/de/), [ZHB Luzern](https://www.zhbluzern.ch/theke/sempacherstrasse) and [ZB Zürich](https://www.zb.uzh.ch/).

> This MCP server was developed by the [Research and Infrastructure Support](https://rise.unibas.ch/en/) (RISE) group at the University of Basel. We are particularly interested in exploring the research opportunities, methodological risks, and technical challenges posed by retrieving and analysing data with LLMs. Other cultural heritage MCP servers we have built include [Rijksmuseum](https://github.com/kintopp/rijksmuseum-mcp-plus), [Iconclass](https://github.com/kintopp/rijksmuseum-iconclass-mcp), and [Odeuropa](https://github.com/kintopp/odeuropa-eokg-mcp). If you would like to collaborate with us in this area, please [get in touch](mailto:rise@unibas.ch).

## Research Scenarios

The sample [research-scenarios](docs/research-scenarios.md) are multilingual prompts designed to showcase the MCP server's capabilities. Alongside each prompt is a `demo` link to a previously saved response generated with an AI assistant (Claude) which you can review to see how well the server works in practice. In addition, the scenarios include one example that draws on the server's command-line client.

## Install

### Hosted

The easiest way to start is to install the Books as Data plugin. It adds the hosted version of the server as a connector. The server needs no account or sign-in information. The public deployment accepts requests from any web origin, because the server only reads. A copy you run yourself checks the Origin and Host headers by default (see [docs/deploy.md](docs/deploy.md)). Note: If you are on a free subscription plan, the use of any MCP server will consume your free usage quickly.

**Claude** ([claude.ai](https://claude.ai), or the Claude [desktop app](https://claude.com/download)): *// recommended* 

1. Download [`books-as-data-claude.zip`](https://github.com/kintopp/books-as-data/raw/refs/heads/main/plugin/books-as-data-claude.zip). Do not unzip it.
2. In Claude, go to *Settings* → _Plugins_ → *Browse plugins* (scroll down to the bottom) → *Add* → _Upload plugin_ and choose the file.
3. Open the plugin, go to its _Connectors_ tab, and add the "Books-as-Data" connector.
4. If you like, set the permissions for its tools in _Customize_ → _Connectors_, for example to "Always allow".
5. To use it, start a new chat and select the plugin via the + symbol, or mention "Books as Data" at the start of the prompt. Claude asks for permission the first time each tool is used. All tools are read only.

A free Claude account allows only one custom connector. To make room for it, you will need to remove (not just disable) any existing custom connector in _Customize_ → _Connectors_ first. Anthropic's [plugin instructions](https://claude.com/docs/plugins/overview#install-a-plugin) provide more details. If you added Books as Data as a custom connector before, remove it before you install the plugin, so the assistant does not see the tools twice. 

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

Please see the [technical guide](docs/technical-guide.md) for details on different local installation options.

## Tools

All eleven tools are read-only and return both a human-readable summary (`content[].text`) and structured data (`structuredContent`). A typical flow: search → refine with facets/autocomplete → open a record → read its full text or inspect a page image.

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
| [`sgbr_spelling_variants`](docs/tools.md#sgbr_spelling_variants) | Finds further period spellings of a German, French, Latin, Italian or English word after a first search, from spelling rules, lists of period spellings and, for German words only, two outside dictionary services (Schweizerisches Idiotikon; Adelung and Campe at the Wörterbuchnetz), counts what each adds, and returns passages for the ones that need a look. |
| [`sgbr_guide`](docs/tools.md#sgbr_guide) | Serves the research guidance for the other tools, one topic per call, e.g. the collection, query-syntax traps, historic spelling, OCR, facets, citing pages, fold-out plates. A model reads it before its first search; it comes from the server, so it is always current. |

See [tool descriptions and parameters](docs/tools.md) for the description of each individual tool and its full parameter list.

## CLI

You can also use a command-line client, `scripts/cli.mjs` (bin `bbad`), with one verb for each of the eleven MCP tools. For details, please see the [technical guide](docs/technical-guide.md).

## Development

The server is plain Node.js (version 24) with no build step, and its only runtime dependencies are the MCP SDK and `zod`. After `npm install`, `npm start` serves it over stdio and `npm run serve` over HTTP at `/mcp`. `npm test` runs the offline test suite, which uses prepared sample responses in place of the library's services; `npm run test:live` also runs the tests against the live services. The [technical guide](docs/technical-guide.md#development) lists every script and describes the architecture and the source tree, and the [deployment notes](docs/deploy.md) cover the hosted server.

## Citation

If you use the Books as Data MCP server in your research, please cite it as follows:

**APA (7th ed.)**

> Bosse, A. (2026). *Books as Data MCP Server* (Version 0.35.0) [Software]. Research and Infrastructure Support (RISE), University of Basel. https://github.com/kintopp/books-as-data

**BibTeX**
```bibtex
@software{bosse_2026_books_as_data_mcp,
  author    = {Bosse, Arno},
  title     = {{Books as Data MCP Server}},
  year      = {2026},
  version   = {0.35.0},
  publisher = {Research and Infrastructure Support (RISE), University of Basel},
  url       = {https://github.com/kintopp/books-as-data},
  orcid     = {0000-0003-3681-1289},
  note      = {Developed with Claude Code (Anthropic, \url{https://www.anthropic.com})}
}
```

Cite the books and pages you report separately, as records of the [*Books as Data*](https://books-as-data.ch/en) platform. The platform asks that publications refer to its website or embed material through IIIF. `sgbr_get_record` returns a ready-to-use CSL-JSON citation, a viewer URL and the IIIF manifest for each record.

## License

[MIT](./LICENSE) © 2026 University of Basel. The licence covers the code, not the Books as Data records, scans and full texts it queries.

The word lists in [`src/data/`](src/data/NOTICE.md) have licences of their own. The German ones are adapted from [DTAK-transnormer-basic](https://huggingface.co/datasets/textplus-bbaw/dtak-transnormer-basic-v1) (Yannic Bracke, Berlin-Brandenburg Academy of Sciences and Humanities), the French ones from [Wikisource:Dictionnaire](https://fr.wikisource.org/wiki/Wikisource:Dictionnaire) and [LEM17](https://github.com/e-ditiones/LEM17), the Latin one from the [LiLa Lemma Bank](https://github.com/CIRCSE/LiLa_Lemma-Bank), [Whitaker's Words](https://github.com/mk270/whitakers-words) and the [Noscemus Digital Sourcebook](https://zenodo.org/records/15040256), the Italian ones from the [LiITA Lemma Bank](https://github.com/LiITA-LOD/LiITA_LemmaBank) and [Morph-it!](https://docs.sslmit.unibo.it/doku.php?id=resources:morph-it). They are licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), the three Italian ones made from Morph-it! alone under [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/), except the four files from LEM17, which are under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) and may not be used commercially. The English one is made from [SCOWL](http://wordlist.aspell.net/), under SCOWL's own permissive notice.

Those are governed by the platform's [Terms of Use](https://books-as-data.ch/en/terms-of-use) and by the rights statement each record carries:

- The scans and OCR texts from the collaboration with Google Books are under a contractual embargo and carry the rights statement [No Copyright – Non-Commercial Use Only](https://rightsstatements.org/page/NoC-NC/1.0/). During the embargo, the terms prohibit commercial use (academic publications excepted, if Google's images are not their main or sole content) and any redistribution, in whole or in part, including through public repositories or aggregators. The end of the embargo is noted on each digitised item.
- Material from e-rara is marked with the [Public Domain Mark](https://creativecommons.org/publicdomain/mark/1.0/) and may be used without restriction.
- Material from the Bavarian State Library and the Austrian National Library, integrated through IIIF, is subject to similar restrictions; its terms are linked from each item.

For larger quantities of material for non-commercial research, the platform asks you to contact info@books-as-data.ch.

[![Glama MCP server](https://glama.ai/mcp/servers/kintopp/books-as-data/badges/score.svg)](https://glama.ai/mcp/servers/kintopp/books-as-data)
