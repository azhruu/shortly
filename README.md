# Shortly

**A tiny URL shortener API in pure Node.js — zero dependencies.** No Express, no npm install: just `node server.js`.

![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-blue?style=for-the-badge)
![Status](https://img.shields.io/badge/status-actively%20building-brightgreen?style=for-the-badge)

## Run it

```bash
node server.js            # http://localhost:3000
```

Open the landing page to shorten a link in the browser, or use the API:

## API

```bash
# Create a short link
curl -X POST localhost:3000/api/shorten \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://example.com/a/very/long/link"}'
# → {"code":"aB3xK9","shortUrl":"http://localhost:3000/aB3xK9"}

# Create a short link with a custom alias (1-30 chars: letters, digits, _ or -)
curl -X POST localhost:3000/api/shorten \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://example.com", "alias": "my-link"}'
# → {"code":"my-link","shortUrl":"http://localhost:3000/my-link"}
# A taken or invalid alias returns 409 / 400 with an error message.
# Sending "alias": null, an empty string (a form field left blank),
# or omitting it generates a code for you.
# "api", "expired" and "health" are reserved aliases — they would
# shadow a fixed route instead of redirecting, so they are rejected.

# Use it (302 redirect, click counted)
# Redirects carry Cache-Control: no-store, so a browser or proxy never
# caches the 302 and skips the server — a cached redirect would stop
# clicks being counted and let an expired link keep working.
curl -i localhost:3000/aB3xK9

# Probe it without counting a click (HEAD: same 302 headers, no body)
curl -I localhost:3000/aB3xK9

# List all links with click counts (each entry also reports "expired", its "shortUrl" and "lastClicked" — null when never clicked — like the stats endpoint)
curl localhost:3000/api/links
# Only dead links, or only live ones:
curl "localhost:3000/api/links?expired=true"
curl "localhost:3000/api/links?expired=false"
# A blank filter (?expired=) means "no filter", like omitting it.
# Search by code or target URL (case-insensitive substring; a blank
# ?q= lists everything, and it combines with the expired filter):
curl "localhost:3000/api/links?q=example.com"
# Order the list: most-clicked first, newest first, alphabetical,
# most recently clicked first (never-clicked links last), or soonest
# to expire first (never-expiring links last)
# (ties break by code; a blank ?sort= keeps insertion order):
curl "localhost:3000/api/links?sort=clicks"
curl "localhost:3000/api/links?sort=created"
curl "localhost:3000/api/links?sort=code"
curl "localhost:3000/api/links?sort=lastClicked"
curl "localhost:3000/api/links?sort=expiresAt"
# Cap how many entries come back (applied after the filter and sort,
# so this is the ten most-clicked links; a blank ?limit= lists all,
# and anything that is not a positive whole number is a 400):
curl "localhost:3000/api/links?sort=clicks&limit=10"
# Skip entries before the cap, to page through the list (a blank
# ?offset= starts from the first entry; past the end is empty):
curl "localhost:3000/api/links?sort=clicks&limit=10&offset=10"
# Every list response carries an X-Total-Count header — how many
# entries match the filter before offset/limit — so a paging client
# knows the page count without fetching the whole list to count it:
curl -i "localhost:3000/api/links?limit=10" | grep -i x-total-count
# An unknown query parameter (e.g. ?limt=10) is a 400 naming it and
# the allowed ones (expired, sort, limit, offset, q), not silently
# ignored — a typo must not quietly return the whole store.
# A repeated parameter (?limit=10&limit=20) is a 400 too — which of
# the two values wins would be a silent guess.

# Stats for one link (clicks, created, last click)
curl localhost:3000/api/links/aB3xK9
# → {"code":"aB3xK9","url":"https://example.com/a/very/long/link","shortUrl":"http://localhost:3000/aB3xK9","clicks":1,"created":"...","lastClicked":"..."}
# Unknown codes return 404 with an error message; malformed
# percent-encoding in a code (e.g. %zz) returns 400.

# QR code for a short link (SVG, generated locally — no external service)
curl localhost:3000/api/links/aB3xK9/qr
# → an <svg> QR code for the short URL, ready to print or share.
# Unknown codes return 404 with an error message.

# Health check (for Docker / uptime monitors — no link data involved)
curl localhost:3000/health
# → {"status":"ok","links":3,"expiredLinks":1,"totalClicks":128,"uptimeSeconds":42}

# Update a link — retarget a short URL that has already been shared,
# and/or change its expiry, instead of abandoning it for a fresh code.
# Only the fields sent change (clicks and timestamps are kept), the
# validation is exactly create's, and the answer is the stats shape:
curl -X PUT localhost:3000/api/links/aB3xK9 \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://example.com/the/new/target"}'
curl -X PUT localhost:3000/api/links/aB3xK9 \
  -H 'Content-Type: application/json' \
  -d '{"expiresAt": null}'   # clear the expiry (revives an expired link)
# PATCH works exactly the same way — the update is partial (only the
# fields sent change), so either method describes it; both run the
# same handler and answer with the same stats shape:
curl -X PATCH localhost:3000/api/links/aB3xK9 \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://example.com/the/new/target"}'
# Unknown codes return 404; sending neither field returns 400.
# An unknown field in a create or update body (e.g. "expiry" instead
# of "expiresAt") is a 400 naming the field, not silently ignored.

# Delete a link (its short URL stops redirecting)
curl -X DELETE localhost:3000/api/links/aB3xK9
# → {"code":"aB3xK9","deleted":true}
# Unknown codes return 404 with an error message.

# Purge every expired link at once (live links are untouched)
curl -X DELETE localhost:3000/api/links/expired
# → {"deleted":2}
# "expired" is a reserved alias, so it can never be a link code.
# "health" is reserved for the same reason: it would shadow the
# GET /health endpoint instead of redirecting.

# Create a link that expires (ISO 8601 date in the future)curl -X POST localhost:3000/api/shorten \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://example.com", "expiresAt": "2027-01-01T00:00:00.000Z"}'
# → {"code":"...","shortUrl":"...","expiresAt":"2027-01-01T00:00:00.000Z"}
# After expiry the short URL answers 410 Gone (clicks are not counted),
# and the stats endpoint reports "expired": true. An invalid or past
# expiresAt returns 400. Sending "expiresAt": null (the value the
# stats endpoint reports for a link with no expiry), or an empty
# string (a date field left blank), means never expires.
# A non-string expiresAt (a numeric timestamp, an array) is a 400 too —
# it is not silently coerced into a date. The string must be real
# ISO 8601: loose formats ("Jan 1, 2030") are rejected, and impossible
# dates ("2030-02-30") no longer roll over to a different day.
```

Links persist in `data.json` (override with the `DATA_FILE` env var); the base URL is set with `BASE_URL`. Writes are atomic — the store is written to `data.json.tmp` and renamed over `data.json` — so a crash mid-write can never leave a half-written store behind. If a write fails (disk full, read-only volume, missing parent directory), the server logs the failure to stderr and keeps serving instead of crashing: a create rolls the link back and answers 500 rather than claiming a 201 for a link that would vanish on restart. If the store is found damaged on startup (unparsable, or valid JSON that is not an object), it is moved aside to `data.json.corrupt-<timestamp>` with a warning on stderr instead of being silently discarded, so it can be inspected or repaired while the server starts on an empty store. Entries inside an otherwise valid store that are not links at all (a `null` or string entry, a non-URL target) are dropped at load with a stderr warning naming their codes, while the valid links around them are kept.

## Docker

One-command deployment — no Node or npm needed on the host:

```bash
docker compose up -d    # http://localhost:3000
```

Links persist in a named volume (`shortly-data`), so they survive container restarts. Without Compose:

```bash
docker build -t shortly .
docker run -d -p 3000:3000 -v shortly-data:/data --name shortly shortly
```

Set `BASE_URL` to the public address when deploying behind a domain (e.g. `-e BASE_URL=https://short.example.com`). The image runs as the non-root `node` user, has zero dependencies, and ships a health check on `/health`. Stopping the container (`docker stop`, SIGTERM) shuts the server down gracefully: it stops taking new connections, lets in-flight requests finish, then exits cleanly.

## Tests

Automated endpoint tests using only Node's built-in test runner — no dependencies:

```bash
npm test            # node --test test/*.test.js
```

`test/api.test.js` starts the real server on an ephemeral port with a throwaway data file and covers creating links, redirects with click counting and Cache-Control: no-store (so a cached 302 can never bypass the server), `X-Content-Type-Options: nosniff` on every response (landing page, health, API, redirect and HEAD probe, so no reply is ever MIME-sniffed into another type), atomic persistence (the data file on disk is always complete JSON, with no stray temp file left behind), HEAD probes that return the redirect headers without counting a click (and answer 404/410 with headers only for missing/expired codes), listing and stats (including the `?expired=true|false` list filter, with a 400 for any other value), custom aliases (including clashes and reserved words), a target URL with an embedded newline stored in normalised form so its redirect can never crash the server, invalid input, non-object JSON bodies (400, and the server stays up), malformed percent-encoding in a link code (400, and the server stays up), oversized bodies, link expiry (410 after expiry, with the expired flag shown in the list), deletes, and the bulk purge of expired links. `test/persist-failure.test.js` spawns the real server with an unwritable store and verifies a failed persist answers 500 with the link rolled back (instead of a 201 for a link that would vanish on restart) and the server keeps serving, and that a failed persist on delete answers 500 with the link kept (instead of a 200 for a delete that would reappear on restart). `test/corrupt-store.test.js` spawns the real server with a damaged store and verifies it is moved aside to a `data.json.corrupt-<timestamp>` backup with a stderr warning — for both unparsable JSON and valid JSON that is not an object — while the server starts on an empty store and keeps working, and that invalid entries inside an otherwise valid store are dropped at load while the valid links around them keep redirecting. `test/shutdown.test.js` spawns the real server as a child process and verifies SIGTERM shuts it down gracefully with exit code 0 and the port closed. `test/credentials.test.js` verifies target URLs with embedded credentials are rejected with 400, so a password is never stored and handed back by the list/stats endpoints. `test/rate-limit.test.js` verifies the 30-per-minute cap trips on the 31st request with a 429 and a `Retry-After` header. `test/qr.test.js` covers the QR endpoint (SVG response, 404 for unknown codes, 410 for expired links, landing-page button) and the generator itself: finder/timing/dark-module layout, format information reading back as EC level L with the chosen mask, version selection, and the 271-byte limit. `test/makecode.test.js` checks the code generator directly: every code is 6 characters from the allowed alphabet and 1000 generations produce no duplicate. `test/proto-alias.test.js` verifies inherited Object names are not phantom links (GET /constructor is a 404, not a crash) and that "__proto__" works as a normal alias that persists to disk. `test/null-expiry.test.js` verifies `expiresAt: null` creates a link that never expires, matching the null the stats endpoint reports, while an invalid expiry still returns 400. `test/null-alias.test.js` verifies `alias: null` generates a code instead of returning 400, while a non-string alias still returns 400. `test/empty-alias.test.js` verifies an empty or whitespace-only alias (a form field left blank) also generates a code, while a real alias with stray spaces still returns 400. `test/empty-expiry.test.js` verifies an empty or whitespace-only `expiresAt` (a date field left blank) creates a link that never expires, while a real date with stray spaces still returns 400. `test/expires-at-type.test.js` verifies a non-string `expiresAt` (a numeric timestamp, a one-element array, a boolean, an object) is a 400 instead of being silently coerced by `new Date()`, while an ISO string and null still work. `test/expires-at-format.test.js` verifies `expiresAt` must be a real ISO 8601 date — loose formats and impossible dates that `new Date()` would parse or roll over are a 400, while a date-only value and a time with offset still work. `test/method-not-allowed.test.js` verifies a known path hit with the wrong method (PUT /api/shorten, POST /health) answers 405 with an `Allow` header instead of a misleading 404, unknown paths stay 404, and a HEAD probe on a GET-only route gets headers only. `test/list-limit.test.js` verifies `?limit=N` caps the list after filtering and sorting (so `?sort=clicks&limit=2` is the two most-clicked links), that a blank `?limit=` lists everything, and that 0, a negative, a decimal or a padded value returns 400.

## Limits

- URLs are capped at 2048 characters (longer ones get a 400), and URLs with embedded credentials (`https://user:pass@host/`) are rejected with a 400.
- Request bodies are capped at 64 KiB (larger ones get a 413).
- Aliases are 1–30 characters: letters, digits, `_` or `-`.
- POST /api/shorten is rate-limited to 30 requests per minute per IP (excess requests get a 429 with a `Retry-After` header).
- QR codes are generated locally (byte mode, EC level L, versions 1–10), so a short URL longer than 271 bytes returns a 400 from `/api/links/:code/qr`.

## Roadmap

Custom aliases → per-link stats endpoint → link expiry → rate limiting → automated endpoint tests → QR code for a short link → Dockerfile for one-command deployment. Full plan: [ROADMAP.md](ROADMAP.md).

## License

MIT — see [LICENSE](LICENSE). `test/empty-expired-filter.test.js` verifies a blank `?expired=` list filter (a filter control left unselected) lists everything instead of returning 400, while a padded or unknown value still returns 400. `test/list-sort.test.js` verifies `?sort=clicks|created|code` ordering (including tie-breaking by code and combining with the expired filter), that a blank `?sort=` keeps insertion order, and that an unknown sort value returns 400. `test/list-offset.test.js` verifies `?offset=N` skips entries after filtering and sorting and before `?limit=` (so limit+offset pages the most-clicked list), that a blank `?offset=` starts from the first entry, an offset past the end returns an empty list, and a negative, decimal or padded value returns 400.
 `test/list-search.test.js` verifies `?q=text` matches code or target URL case-insensitively, that a blank `?q=` lists everything, and that search combines with the expired filter, sort and limit (with `X-Total-Count` counting the matches). `test/list-last-clicked.test.js` verifies every list entry reports `lastClicked` (null when never clicked, matching the stats endpoint, and the click time after a real visit). `test/health-total-clicks.test.js` verifies `/health` reports `totalClicks` across all links, that a real click moves it, and that a HEAD probe does not. `test/list-sort-last-clicked.test.js` verifies `?sort=lastClicked` orders most recently clicked first with never-clicked links last (ties by code), and that it combines with `?limit=`. `test/list-sort-expires-at.test.js` verifies `?sort=expiresAt` orders soonest to expire first with never-expiring links last (ties by code), and that it combines with the expired filter and `?limit=`.

`test/update-link.test.js` verifies PUT /api/links/:code retargets a link (normalised target, clicks/timestamps kept, persisted, redirect follows), changes and clears expiry (clearing revives an expired link), rejects everything create rejects without changing the link, and answers 404 for unknown codes with PUT named in the 405 Allow header.
`test/patch-link.test.js` verifies PATCH /api/links/:code updates a link exactly like PUT (retarget with clicks/timestamps kept, expiry set and cleared reviving an expired link, persisted, redirect follows), rejects what create rejects without changing the link, answers 404 for unknown codes, and is named in the 405 Allow header for a link path.
`test/unknown-field.test.js` verifies an unknown field in a create or update body (a typo like `expiry` for `expiresAt`, or `clicks` on an update) is a 400 naming the field and the allowed ones, creating and changing nothing, while known fields still work.
`test/list-unknown-param.test.js` verifies an unknown query parameter on the list endpoint (a typo like `?limt=10`) is a 400 naming the parameter and the allowed ones, while the known parameters still work alone and combined.
`test/list-duplicate-param.test.js` verifies a repeated list query parameter (e.g. `?limit=1&limit=2`) is a 400 naming it instead of silently honouring one value, while each parameter once still works alone and combined.
