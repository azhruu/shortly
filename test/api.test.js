/* Shortly endpoint tests — node:test, zero dependencies.
   Starts the real server on an ephemeral port with a throwaway
   DATA_FILE, then exercises every route over HTTP. Run with:
   npm test (or: node --test test/) */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shortly-test-"));
process.env.DATA_FILE = path.join(tmpDir, "data.json");

const { server } = require("../server");

let base;
test.before(async () => {
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function postShorten(body, rawBody) {
  return fetch(`${base}/api/shorten`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: rawBody !== undefined ? rawBody : JSON.stringify(body),
  });
}

test("GET / serves the landing page", async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/html/);
  assert.match(await res.text(), /Shortly/);
});

test("every response carries X-Content-Type-Options: nosniff", async () => {
  // Landing page (HTML), health (JSON), create (JSON), redirect
  // (302) and a HEAD probe (headers only) — the header must be on
  // all of them, including the HEAD branch that bypasses send().
  const landing = await fetch(`${base}/`);
  assert.equal(landing.headers.get("x-content-type-options"), "nosniff");
  await landing.text();

  const health = await fetch(`${base}/health`);
  assert.equal(health.headers.get("x-content-type-options"), "nosniff");
  await health.text();

  const created = await postShorten({ url: "https://example.com/nosniff" });
  assert.equal(created.status, 201);
  assert.equal(created.headers.get("x-content-type-options"), "nosniff");
  const { code } = await created.json();

  const redirect = await fetch(`${base}/${code}`, { redirect: "manual" });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("x-content-type-options"), "nosniff");
  await redirect.text();

  const head = await fetch(`${base}/${code}`, { method: "HEAD", redirect: "manual" });
  assert.equal(head.status, 302);
  assert.equal(head.headers.get("x-content-type-options"), "nosniff");
  await head.text();
});

test("GET /health reports status, link count, expired count and uptime", async () => {
  await postShorten({ url: "https://example.com/health-check" });
  // A short-lived link, so the expired count has something to report.
  const expiresAt = new Date(Date.now() + 300).toISOString();
  const shortLived = await postShorten({ url: "https://example.com/health-expired", expiresAt });
  assert.equal(shortLived.status, 201);
  await new Promise((r) => setTimeout(r, 400));

  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "ok");
  assert.equal(typeof body.links, "number");
  assert.ok(body.links >= 2);
  assert.equal(body.expiredLinks, 1);
  assert.equal(typeof body.uptimeSeconds, "number");
  assert.ok(body.uptimeSeconds >= 0);
});

test("POST /api/shorten creates a link and GET /:code redirects it", async () => {
  const created = await postShorten({ url: "https://example.com/a/very/long/link" });
  assert.equal(created.status, 201);
  const body = await created.json();
  assert.equal(typeof body.code, "string");
  assert.equal(body.code.length, 6);
  assert.ok(body.shortUrl.endsWith(`/${body.code}`));

  const redirect = await fetch(`${base}/${body.code}`, { redirect: "manual" });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), "https://example.com/a/very/long/link");
  // A cached 302 would skip the server on repeat visits, so redirects
  // must never be cached: clicks would stop counting and expiry checks
  // would stop running.
  assert.equal(redirect.headers.get("cache-control"), "no-store");

  const stats = await fetch(`${base}/api/links/${body.code}`);
  assert.equal((await stats.json()).clicks, 1);
});

test("a URL with an embedded newline is stored normalised and redirects safely", async () => {
  // The URL parser strips tabs/newlines, so this parses — but storing
  // it raw would put the newline in the redirect's Location header,
  // where writeHead throws ERR_INVALID_CHAR and crashes the server.
  const created = await postShorten({ url: "https://example.com/a\nb c" });
  assert.equal(created.status, 201);
  const { code } = await created.json();

  const redirect = await fetch(`${base}/${code}`, { redirect: "manual" });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), "https://example.com/ab%20c");
  // The server is still alive after the redirect.
  assert.equal((await fetch(`${base}/health`)).status, 200);
});

test("persistence is atomic: the data file on disk is always complete JSON", async () => {
  const created = await postShorten({ url: "https://example.com/atomic-persist" });
  assert.equal(created.status, 201);
  const { code } = await created.json();

  // The store on disk parses as JSON and holds the new link, and the
  // temp file the write goes through is gone after the rename.
  const stored = JSON.parse(fs.readFileSync(process.env.DATA_FILE, "utf8"));
  assert.equal(stored[code].url, "https://example.com/atomic-persist");
  assert.equal(fs.existsSync(`${process.env.DATA_FILE}.tmp`), false);

  // A click also persists through the same atomic write.
  await fetch(`${base}/${code}`, { redirect: "manual" });
  const storedAfterClick = JSON.parse(fs.readFileSync(process.env.DATA_FILE, "utf8"));
  assert.equal(storedAfterClick[code].clicks, 1);
  assert.equal(fs.existsSync(`${process.env.DATA_FILE}.tmp`), false);
});

test("HEAD /:code returns redirect headers without counting a click", async () => {
  const created = await postShorten({ url: "https://example.com/head-check" });
  assert.equal(created.status, 201);
  const { code } = await created.json();

  const head = await fetch(`${base}/${code}`, { method: "HEAD", redirect: "manual" });
  assert.equal(head.status, 302);
  assert.equal(head.headers.get("location"), "https://example.com/head-check");
  assert.equal(head.headers.get("cache-control"), "no-store");
  assert.equal(await head.text(), "");

  // A HEAD probe is not a visit: the click count is still 0.
  const stats = await fetch(`${base}/api/links/${code}`).then((r) => r.json());
  assert.equal(stats.clicks, 0);
  assert.equal(stats.lastClicked, null);

  // A real GET afterwards still counts exactly one click.
  await fetch(`${base}/${code}`, { redirect: "manual" });
  assert.equal((await fetch(`${base}/api/links/${code}`).then((r) => r.json())).clicks, 1);

  // HEAD on an unknown code is a 404 with no body, same as GET.
  const missingHead = await fetch(`${base}/no-such-code`, { method: "HEAD", redirect: "manual" });
  assert.equal(missingHead.status, 404);
  assert.equal(await missingHead.text(), "");
});

test("HEAD on an expired link is a 410 with no body", async () => {
  const expiresAt = new Date(Date.now() + 300).toISOString();
  const created = await postShorten({ url: "https://example.com/head-expired", expiresAt });
  assert.equal(created.status, 201);
  const { code } = await created.json();
  await new Promise((r) => setTimeout(r, 400));

  const head = await fetch(`${base}/${code}`, { method: "HEAD", redirect: "manual" });
  assert.equal(head.status, 410);
  assert.equal(await head.text(), "");
});

test("GET /api/links lists created links", async () => {
  const created = await postShorten({ url: "https://example.com/list-me" });
  const { code } = await created.json();
  const res = await fetch(`${base}/api/links`);
  assert.equal(res.status, 200);
  const links = await res.json();
  assert.ok(Array.isArray(links));
  assert.ok(links.some((l) => l.code === code && l.url === "https://example.com/list-me"));
  // Each list entry carries its shortUrl, like the stats endpoint does.
  // (BASE defaults to localhost:3000, not the test server's ephemeral
  // port, so only the code suffix is asserted here.)
  const listed = links.find((l) => l.code === code);
  assert.ok(listed.shortUrl.endsWith(`/${code}`));
});

test("GET /api/links?expired= filters the list to dead or live links", async () => {
  // One link that expires almost immediately, one that never does.
  const expiresAt = new Date(Date.now() + 300).toISOString();
  const shortLived = await postShorten({ url: "https://example.com/filter-me", expiresAt });
  assert.equal(shortLived.status, 201);
  const { code: doomed } = await shortLived.json();
  const keeper = await postShorten({ url: "https://example.com/filter-keep", alias: "filter-keep" });
  assert.equal(keeper.status, 201);
  await new Promise((r) => setTimeout(r, 400));

  // ?expired=true lists the dead one and hides the live one.
  const dead = await fetch(`${base}/api/links?expired=true`).then((r) => r.json());
  assert.ok(dead.some((l) => l.code === doomed && l.expired === true));
  assert.ok(!dead.some((l) => l.code === "filter-keep"));
  // ?expired=false does the opposite.
  const live = await fetch(`${base}/api/links?expired=false`).then((r) => r.json());
  assert.ok(live.some((l) => l.code === "filter-keep" && l.expired === false));
  assert.ok(!live.some((l) => l.code === doomed));
  // No filter still lists both.
  const all = await fetch(`${base}/api/links`).then((r) => r.json());
  assert.ok(all.some((l) => l.code === doomed));
  assert.ok(all.some((l) => l.code === "filter-keep"));
  // Anything else is a 400.
  const bad = await fetch(`${base}/api/links?expired=maybe`);
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /true or false/);
});

test("GET /api/links/:code reports stats, unknown codes 404", async () => {
  const created = await postShorten({ url: "https://example.com/stats-me" });
  const { code } = await created.json();
  const res = await fetch(`${base}/api/links/${code}`);
  assert.equal(res.status, 200);
  const stats = await res.json();
  assert.equal(stats.url, "https://example.com/stats-me");
  assert.equal(stats.clicks, 0);
  assert.equal(stats.lastClicked, null);
  assert.equal(stats.expired, false);

  const missing = await fetch(`${base}/api/links/does-not-exist`);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, "link not found");
});

test("custom alias: create, clash returns 409, redirect works", async () => {
  const first = await postShorten({ url: "https://example.com/one", alias: "my-link" });
  assert.equal(first.status, 201);
  assert.equal((await first.json()).code, "my-link");

  const clash = await postShorten({ url: "https://example.com/two", alias: "my-link" });
  assert.equal(clash.status, 409);
  assert.match((await clash.json()).error, /already in use/);

  const redirect = await fetch(`${base}/my-link`, { redirect: "manual" });
  assert.equal(redirect.status, 302);
});

test("invalid inputs are rejected with 400", async () => {
  const cases = [
    [{ url: "not a url" }, /invalid URL/],
    [{ url: "ftp://example.com/file" }, /only http\/https/],
    [{ url: "https://example.com", alias: "bad alias!" }, /alias must be/],
    [{ url: "https://example.com", alias: "api" }, /reserved/],
    [{ url: "https://example.com", alias: "expired" }, /reserved/],
    [{ url: "https://example.com", alias: "health" }, /reserved/],
    [{ url: "https://example.com", alias: "x".repeat(31) }, /alias must be/],
    [{ url: "https://example.com", expiresAt: "not-a-date" }, /valid ISO 8601/],
    [{ url: "https://example.com", expiresAt: "2000-01-01T00:00:00.000Z" }, /in the future/],
    [{ url: "https://example.com/" + "a".repeat(2048) }, /2048 characters or less/],
  ];
  for (const [body, message] of cases) {
    const res = await postShorten(body);
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}`);
    assert.match((await res.json()).error, message);
  }

  const badJson = await postShorten(undefined, "{not json");
  assert.equal(badJson.status, 400);
  assert.match((await badJson.json()).error, /invalid JSON/);
});

test("oversized body returns 413", async () => {
  const res = await postShorten(undefined, JSON.stringify({ url: "https://example.com", pad: "x".repeat(70 * 1024) }));
  assert.equal(res.status, 413);
  assert.match((await res.json()).error, /64 KiB|65536/);
});

test("expiry: future expiresAt is stored, expired links answer 410", async () => {
  const expiresAt = new Date(Date.now() + 1000).toISOString();
  const created = await postShorten({ url: "https://example.com/short-lived", expiresAt });
  assert.equal(created.status, 201);
  const { code } = await created.json();
  assert.equal((await fetch(`${base}/api/links/${code}`).then((r) => r.json())).expiresAt, expiresAt);

  await new Promise((r) => setTimeout(r, 1300));

  const redirect = await fetch(`${base}/${code}`, { redirect: "manual" });
  assert.equal(redirect.status, 410);
  assert.match((await redirect.json()).error, /expired/);

  // The list endpoint mirrors the stats endpoint: expired links are
  // flagged there too, so a client can spot them without a per-link call.
  const listed = await fetch(`${base}/api/links`).then((r) => r.json());
  assert.equal(listed.find((l) => l.code === code).expired, true);
});

test("DELETE /api/links/expired purges only expired links", async () => {
  // One link that expires almost immediately, one that never does.
  const expiresAt = new Date(Date.now() + 300).toISOString();
  const shortLived = await postShorten({ url: "https://example.com/purge-me", expiresAt });
  assert.equal(shortLived.status, 201);
  const { code: doomed } = await shortLived.json();
  const keeper = await postShorten({ url: "https://example.com/keep-me", alias: "keep-me" });
  assert.equal(keeper.status, 201);
  await new Promise((r) => setTimeout(r, 400));

  // Earlier tests may have left their own expired links behind, so
  // the purge count is "at least the one we just expired", not exact.
  const purge = await fetch(`${base}/api/links/expired`, { method: "DELETE" });
  assert.equal(purge.status, 200);
  const { deleted } = await purge.json();
  assert.ok(deleted >= 1);

  assert.equal((await fetch(`${base}/api/links/${doomed}`)).status, 404);
  assert.equal((await fetch(`${base}/${doomed}`, { redirect: "manual" })).status, 404);
  // The permanent link survives the purge untouched.
  assert.equal((await fetch(`${base}/api/links/keep-me`)).status, 200);
  assert.equal((await fetch(`${base}/keep-me`, { redirect: "manual" })).status, 302);

  // A second purge finds nothing left to drop.
  const again = await fetch(`${base}/api/links/expired`, { method: "DELETE" });
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { deleted: 0 });
});

test("DELETE removes a link and its short URL stops redirecting", async () => {
  const created = await postShorten({ url: "https://example.com/delete-me", alias: "gone-soon" });
  assert.equal(created.status, 201);

  const deleted = await fetch(`${base}/api/links/gone-soon`, { method: "DELETE" });
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { code: "gone-soon", deleted: true });

  assert.equal((await fetch(`${base}/gone-soon`, { redirect: "manual" })).status, 404);
  assert.equal((await fetch(`${base}/api/links/gone-soon`)).status, 404);

  const missing = await fetch(`${base}/api/links/never-existed`, { method: "DELETE" });
  assert.equal(missing.status, 404);
});

test("unknown short code and unknown route return 404", async () => {
  assert.equal((await fetch(`${base}/no-such-code`, { redirect: "manual" })).status, 404);
  assert.equal((await fetch(`${base}/api/whatever`)).status, 404);
});

test("malformed percent-encoding in a link code returns 400 and the server stays up", async () => {
  // %zz is not valid percent-encoding: decodeURIComponent throws on it,
  // which used to crash the server process (uncaught URIError). Every
  // route that decodes a code from the path must answer 400 instead.
  for (const [path, method] of [
    ["/api/links/%zz", "GET"],
    ["/api/links/%zz", "DELETE"],
    ["/api/links/%zz/qr", "GET"],
  ]) {
    const res = await fetch(`${base}${path}`, { method });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /invalid URL encoding/);
  }
  // The server is still alive after the bad requests.
  assert.equal((await fetch(`${base}/health`)).status, 200);
});

test("malformed request target returns 400 and the server stays up", async () => {
  // An absolute-form request target with a bad host (http://%zz/)
  // makes new URL throw, which used to crash the server process
  // (uncaught TypeError). fetch() normalises the URL before sending,
  // so the raw target is sent with http.request instead.
  const port = new URL(base).port;
  const status = await new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: "http://%zz/", method: "GET" },
      (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
    req.on("error", reject);
    req.end();
  });
  assert.equal(status, 400);
  // The server is still alive after the bad request.
  assert.equal((await fetch(`${base}/health`)).status, 200);
});
