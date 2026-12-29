# Hosted deployment

`src/http.js` serves the same ten tools over stateless Streamable HTTP, so claude.ai and other web clients can use them without a local install. `src/index.js` stays the stdio entry, and the only one the `.mcpb` bundle ships. The server holds no credentials and only reads the public `books-as-data.ch` services.

The endpoint is `POST /mcp`. Every other path answers 404. `GET /health` is public and returns `{ status, server, version, commit, node }`. `GET /icon.png` and `GET /favicon.ico` serve the plugins' logo, and the server names `/icon.png` as its icon in `serverInfo.icons`, for clients that show a connector's icon. `GET` and `DELETE` on the endpoint answer 405, because there are no sessions; the one exception is a browser's `GET` (an `Accept` naming `text/html`), which gets a static page in English and German that sends the reader to the install instructions. Every `/mcp` answer carries `Vary: Accept, Origin`, and every response `X-Content-Type-Options: nosniff` and `Strict-Transport-Security: max-age=31536000` (without `includeSubDomains`, since other people's apps share Railway's `up.railway.app`).

The HTTP entry serves anonymous access only. It refuses to start with `SGBR_ACCESS_TOKEN` set, because a shared endpoint must not serve ACL-restricted records to everyone who has the URL.

## Run locally

```sh
npm run serve             # listens on 127.0.0.1:3000
PORT=8080 npm run serve
```

Point the inspector at `http://localhost:3000/mcp` with `npx @modelcontextprotocol/inspector`.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Listen port (Railway sets it). `0` picks a free port. |
| `MCP_ALLOWED_ORIGINS` | claude.ai, claude.com, chatgpt.com, openai.com, mistral.ai and their subdomains | Comma-separated hostnames or `*.host` globs. **Replaces** the defaults, so list them again to add one. `*` alone turns the check off (logged at startup); the hosted server runs this way. A mismatch is 403. An entry that is no hostname stops the server at startup. |
| `MCP_ALLOWED_HOSTS` | unset | Comma-separated hostnames the `Host` header must match. `RAILWAY_PUBLIC_DOMAIN` and localhost are added. With neither set, only localhost passes, or, with a `MCP_BIND_HOST` other than loopback, the Host check is off (logged at startup). `/health` is never checked. An entry that is no hostname, a glob included, stops the server at startup. |
| `MCP_BIND_HOST` | `127.0.0.1`; `0.0.0.0` when `RAILWAY_PUBLIC_DOMAIN` is set | Listen address. `railway run` sets `RAILWAY_PUBLIC_DOMAIN` locally too. |
| `SGBR_HTTP_RESPONSE_TIMEOUT_MS` | `235000` | Wall-clock limit per request to the endpoint, then 504, or the stream is cut if it has started. Kept under claude.ai's 240 s per tool call. |
| `SGBR_HTTP_MAX_INFLIGHT` | `16` | Tool calls the endpoint runs at once; any other request counts as one. More get 503 with `Retry-After: 5`. |
| `SGBR_GLAMA_CLAIM` | unset | Glama's connector claim token. When set, `GET /.well-known/glama.json` serves it as the domain ownership proof; otherwise that path is 404. A value with characters other than letters, digits, `_` and `-` stops the server at startup. Keep it set after the claim: Glama re-checks daily. |

The other variables in the [technical guide's configuration table](technical-guide.md#configuration-env-vars) apply too, except `SGBR_ACCESS_TOKEN`. `SGBR_ENTRY_POINT` defaults to `http`, so the outbound `User-Agent` tells hosted traffic apart.

## Caller IP

The library allowlists the server's Railway egress IPs and counts its limits per caller instead, by the `X-Forwarded-For` header the server sends. The server takes the caller from the `X-Real-IP` header that Railway's edge sets on every public request, and only when `RAILWAY_PUBLIC_DOMAIN` is set: anywhere else a client could write the header itself. It never passes on a client's own `X-Forwarded-For`, and sends no header when `X-Real-IP` is missing or is not a single IP address. It sends the header only to the library's configured endpoints. For claude.ai, ChatGPT and Le Chat, the caller is the platform's server, not the person using it.

The header goes only to the origins of the four configured library endpoints, never to another host, including one a record names, and no log line records it. A response served from the server's cache sends no request, and a fetch that two concurrent callers share carries the first caller's IP. Requests over Railway's private network (`*.railway.internal`) bypass the edge, so another service in the same project could set its own `X-Real-IP`.

The Origin check lets through a missing Origin, `null`, schemes other than http(s), and loopback. Requests over 1 MiB get 413, and compressed request bodies 415. A body that has not arrived within 10 s gets 408; until it has, the request takes no slot, and at most 128 such requests are held. A JSON-RPC batch, which only the 2025-03-26 protocol has, may hold 8 messages (or `SGBR_HTTP_MAX_INFLIGHT`, if that is lower), and each of its tool calls takes a slot; a longer one gets 400. Railpack installs the Node version in `.nvmrc`.

## Network egress

Railway has no egress rules, so the server enforces its own list of hosts in code (`src/lib/egress.js`). It checks every request before it is sent, and every redirect hop again. Two kinds of host are allowed:

- **The library's hosts:** the origins of the four configured endpoints (`SGBR_GRAPHQL_ENDPOINT`, `SGBR_FULLTEXT_ENDPOINT`, `SGBR_IMAGE_ENDPOINT`, `SGBR_OCR_ENDPOINT`). With the defaults that is only `https://books-as-data.ch`. These are the only hosts that receive the caller's IP.
- **Outside services:** a fixed list in the code, which no environment variable can change. It is empty today.

A request or redirect to any other host fails, as does a redirect from an outside service to a different origin. A redirect between two library origins drops the `Authorization` header, as fetch does.

To add an outside service:

1. Add an entry with its name and origin to `OUTSIDE_ORIGINS` in `src/lib/egress.js`.
2. Add a line to the README's privacy statement that names the service and says what it receives.
3. Add a test that calls the service through its client against the stub, and checks that it receives no `X-Forwarded-For`.

## Logs

Every tool call writes one JSON line to stderr: `tool`, `ms`, `ok`, `level`, `input`, `output_bytes`, `structured_bytes`, `progress_token` when the client asked for progress, and on failure `error_type`, `status` and the `error` message. `input` holds the arguments the assistant sent, after schema defaults are filled in, not the user's prompt. On the 2026-07-28 protocol each line also names the client, from the request's envelope: `client`, `client_version`, `protocol`, and the names of its `capabilities` and `extensions`. A 2025 client names itself only in `initialize`, which writes one line of its own (`msg: "initialize"`) with the same fields; its tool calls carry no client. Every client-supplied string is cut at 100 characters, and each list at 20 names. A call the SDK rejects for a bad schema writes no line. A JSON-RPC batch adds a line of its own (`msg: "batch"`) with its number of `messages` and `calls`, and `ok: false` when it was refused. The line holds no caller IP; Railway's own HTTP logs do, and for the hosted chat apps that is the provider's address. Railway keeps both for 30 days.

## Railway

The service `books-as-data`, in the Railway project `endearing-warmth` shared with other services, runs `node src/http.js` with `/health` as its health check, one replica in `europe-west4-drams3a` and a 1 GB memory limit. Its configuration is `.railway/railway.ts`, which declares the partial `books-as-data`, so it never touches the other services of the project.

- `railway config plan` is read only. Stop on any change to another service or to a variable.
- `railway config apply --yes` applies it and starts a deployment from `main` at once. Claude's auto mode blocks it, so run it yourself (`! railway config apply --yes` in Claude Code).
- Code deploys from GitHub on every push to `main` that touches `src/`, `package.json` or `package-lock.json`. A push of notes, tests, docs, scripts or the skill does not redeploy.
- Variables are set by hand and stay out of the file, which declares them unmanaged so that an apply does not drop them: `railway variable set MCP_ALLOWED_HOSTS=<host> -s books-as-data`. Setting one redeploys the service; add `--skip-deploys` to set it without, and redeploy later with `railway redeploy -s books-as-data --yes`.
- A failed startup (a token set, a bad Origin entry) fails the health check, so Railway keeps the previous deployment serving.
- The public domain comes from `railway domain -s books-as-data`.

## Add it to claude.ai

Settings, Customize, Connectors, Add custom connector. Use the URL `https://<domain>/mcp` and no authentication.

## Limits

- claude.ai gives up on a tool call after 240 s. The server cuts a request at 235 s; a long `sgbr_locate_text` page scan is the slowest call.
- Results are capped at about 150,000 characters.
- The server is stateless: no session survives between requests.
- All hosted users reach the backend from one address. The platform's Terms of Use restrict mass downloads, so do not script bulk calls against the hosted instance.
