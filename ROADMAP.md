# Shortly — Build Roadmap

Each item lands as one complete, tested change.

- [x] Core API: POST /api/shorten, GET /:code redirect with click counting, GET /api/links, JSON persistence, landing page
- [x] Custom aliases (POST with preferred code, clash handling)
- [x] Per-link stats endpoint (GET /api/links/:code)
- [x] DELETE /api/links/:code
- [x] Link expiry (optional expiresAt on create, 410 after expiry)
- [x] Input hardening: max URL length, body size limit
- [x] Basic rate limiting per IP on POST
- [x] Automated endpoint tests (node:test)
- [x] QR code for a short link (landing page)
- [x] Dockerfile for one-command deployment
- [x] Health endpoint (GET /health: status, link count, uptime) used by the Docker health check
- [x] List endpoint reports each link's expired flag, matching the stats endpoint (polish)
- [x] Health endpoint reports expired link count, so monitors can spot dead links without listing them (polish)
- [x] HEAD on a short code returns the redirect headers without counting a click, so previewers can probe a link without inflating its stats (polish)
- [x] Bulk purge of expired links (DELETE /api/links/expired, "expired" now a reserved alias) (polish)
- [x] HEAD on a missing (404) or expired (410) code returns headers only, with no JSON body (polish)
- [x] QR code for an expired link answers 410, matching the redirect instead of handing out a dead short URL (polish)
- [x] Malformed percent-encoding in a link code (e.g. %zz) answers 400 instead of crashing the server with an uncaught URIError (polish)
- [x] Short codes are generated with crypto.randomInt instead of Math.random, so codes are unpredictable and cannot be guessed from earlier ones (polish)
- [x] "health" is a reserved alias, so a custom alias can never shadow the GET /health endpoint the way "expired" could shadow the bulk purge (polish)
- [x] List endpoint includes each link's shortUrl, matching the stats endpoint and the create response (polish)
- [x] List endpoint accepts `?expired=true|false`, so a monitor can list only dead or only live links without fetching and sifting the whole store (polish)
- [x] Redirects send Cache-Control: no-store, so a browser or proxy can never cache the 302 and silently skip click counting or expiry checks (polish)
- [x] Persistence is atomic (write to data.json.tmp, then rename), so a crash mid-write can never leave a half-written data.json that load() would discard as {} — losing every link (polish)
- [x] Graceful shutdown on SIGTERM/SIGINT: the server stops taking new connections, lets in-flight requests finish, then exits 0, so `docker stop` never drops a request mid-flight (polish)
- [x] Malformed request target (e.g. absolute-form `http://%zz/`) answers 400 instead of crashing the server with an uncaught TypeError from `new URL` (polish)
- [x] A corrupt store (unparsable, or valid JSON that is not an object) is moved aside to `data.json.corrupt-<timestamp>` with a stderr warning instead of being silently discarded and overwritten, so a damaged store can be inspected or repaired (polish)
- [x] Every response carries `X-Content-Type-Options: nosniff`, so a browser never MIME-sniffs a reply into another type — most importantly the QR SVG, which must never be reinterpreted as HTML (polish)
- [x] A non-object JSON body (`null`, a number, a string or an array) to POST /api/shorten answers 400 instead of crashing the server with an uncaught TypeError from reading body.url on null (polish)
- [x] A failed persist (disk full, read-only volume, missing parent directory) no longer crashes the server with an uncaught throw from inside a request handler: persist() returns false and logs to stderr, a create rolls the link back and answers 500 instead of claiming a 201 for a link that would vanish on restart, and the server keeps serving (polish)
- [x] DELETE /api/links/:code and the bulk purge of expired links roll back and answer 500 when persist() fails, instead of claiming a delete that would reappear after restart (polish)
- [x] Target URLs are stored as the parsed, normalised href, so a URL with an embedded newline (which the parser silently strips) can never put a raw newline into the redirect's Location header and crash the server with ERR_INVALID_CHAR on the first visit (polish)
- [x] Target URLs with embedded credentials (https://user:pass@host/) are rejected with 400, so a password can never be stored and handed back by the list/stats endpoints or the redirect's Location header (polish)
- [x] A known path hit with the wrong method (PUT /api/shorten, POST /health) answers 405 with an Allow header naming the accepted methods, instead of a misleading 404 that sends clients debugging the URL when the method is the mistake; unknown paths stay 404 and a HEAD probe on a GET-only route gets headers only (polish)
- [x] Invalid entries inside an otherwise valid store (a null or string entry, a non-URL target) are dropped at load with a stderr warning naming their codes, instead of crashing the server on the first /health or list request; valid links around them are kept (polish)
- [x] The link store has no prototype, so GET /constructor answers 404 instead of finding Object's constructor and crashing on its missing url, and "__proto__" is a usable alias that persists instead of silently setting the store's prototype and vanishing on restart (polish)
