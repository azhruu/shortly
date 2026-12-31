/* Update-link test — kept in its own file so it runs in a separate
   process with a fresh server and store.
   PUT /api/links/:code retargets a shared short URL (and/or changes
   its expiry) instead of forcing a fresh code, with exactly the
   validation create applies. */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shortly-test-"));
process.env.DATA_FILE = path.join(tmpDir, "data.json");
// "gone" has already expired, so clearing its expiry must revive it.
fs.writeFileSync(process.env.DATA_FILE, JSON.stringify({
  docs: { url: "https://example.com/old", clicks: 7, created: "2026-01-01T00:00:00.000Z", expiresAt: null, lastClicked: "2026-01-02T00:00:00.000Z" },
  gone: { url: "https://example.com/gone", clicks: 0, created: "2026-01-01T00:00:00.000Z", expiresAt: "2020-01-01T00:00:00.000Z" },
}));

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

async function put(code, body) {
  return fetch(`${base}/api/links/${code}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("PUT retargets a link, keeping clicks and timestamps", async () => {
  const res = await put("docs", { url: "https://example.com/new page" });
  assert.equal(res.status, 200);
  const view = await res.json();
  // Stored normalised, like create; stats shape, history kept.
  assert.equal(view.url, "https://example.com/new%20page");
  assert.equal(view.clicks, 7);
  assert.equal(view.created, "2026-01-01T00:00:00.000Z");
  assert.equal(view.lastClicked, "2026-01-02T00:00:00.000Z");
  assert.equal(view.expiresAt, null);

  // The short URL now redirects to the new target.
  const redirect = await fetch(`${base}/docs`, { redirect: "manual" });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), "https://example.com/new%20page");

  // And the change persisted to disk.
  const stored = JSON.parse(fs.readFileSync(process.env.DATA_FILE, "utf8"));
  assert.equal(stored.docs.url, "https://example.com/new%20page");
});

test("PUT changes and clears expiry; clearing revives an expired link", async () => {
  let res = await put("docs", { expiresAt: "2030-01-01T00:00:00.000Z" });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).expiresAt, "2030-01-01T00:00:00.000Z");

  res = await put("docs", { expiresAt: null });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).expiresAt, null);

  // The expired link answers 410 until its expiry is cleared.
  assert.equal((await fetch(`${base}/gone`, { redirect: "manual" })).status, 410);
  res = await put("gone", { expiresAt: "" });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).expired, false);
  assert.equal((await fetch(`${base}/gone`, { redirect: "manual" })).status, 302);
});

test("PUT rejects what create rejects, and changes nothing", async () => {
  for (const [body, pattern] of [
    [{}, /nothing to update/],
    [{ alias: "other" }, /unknown field "alias"/],
    [{ url: 42 }, /url must be a string/],
    [{ url: "not a url" }, /invalid URL/],
    [{ url: "ftp://example.com" }, /only http\/https/],
    [{ url: "https://user:pass@example.com" }, /must not contain credentials/],
    [{ expiresAt: 1893456000000 }, /valid ISO 8601/],
    [{ expiresAt: "Jan 1, 2030" }, /valid ISO 8601/],
    [{ expiresAt: "2020-01-01T00:00:00.000Z" }, /must be in the future/],
    ["null", /must be a JSON object/],
    ["{oops", /invalid JSON/],
  ]) {
    const res = await put("docs", body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match((await res.json()).error, pattern, JSON.stringify(body));
  }
  const stats = await (await fetch(`${base}/api/links/docs`)).json();
  assert.equal(stats.url, "https://example.com/new%20page");
  assert.equal(stats.expiresAt, null);
});

test("PUT on an unknown code is 404; wrong method lists PUT in Allow", async () => {
  const res = await put("nope", { url: "https://example.com" });
  assert.equal(res.status, 404);

  const wrong = await fetch(`${base}/api/links/docs`, { method: "POST" });
  assert.equal(wrong.status, 405);
  assert.match(wrong.headers.get("allow"), /PUT/);
});
