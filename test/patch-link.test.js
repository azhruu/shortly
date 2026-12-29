/* Patch-link test — kept in its own file so it runs in a separate
   process with a fresh server and store.
   PATCH /api/links/:code is the partial-update twin of PUT: only the
   fields sent change, with exactly the validation create applies. */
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

async function patch(code, body) {
  return fetch(`${base}/api/links/${code}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("PATCH retargets a link, keeping clicks and timestamps", async () => {
  const res = await patch("docs", { url: "https://example.com/new page" });
  assert.equal(res.status, 200);
  const view = await res.json();
  assert.equal(view.url, "https://example.com/new%20page");
  assert.equal(view.clicks, 7);
  assert.equal(view.created, "2026-01-01T00:00:00.000Z");
  assert.equal(view.lastClicked, "2026-01-02T00:00:00.000Z");
  assert.equal(view.expiresAt, null);

  const redirect = await fetch(`${base}/docs`, { redirect: "manual" });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), "https://example.com/new%20page");

  const stored = JSON.parse(fs.readFileSync(process.env.DATA_FILE, "utf8"));
  assert.equal(stored.docs.url, "https://example.com/new%20page");
});

test("PATCH changes and clears expiry; clearing revives an expired link", async () => {
  let res = await patch("docs", { expiresAt: "2030-01-01T00:00:00.000Z" });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).expiresAt, "2030-01-01T00:00:00.000Z");
  // Only the expiry changed: the target from the previous test stands.
  const view = await (await fetch(`${base}/api/links/docs`)).json();
  assert.equal(view.url, "https://example.com/new%20page");

  assert.equal((await fetch(`${base}/gone`, { redirect: "manual" })).status, 410);
  res = await patch("gone", { expiresAt: null });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).expired, false);
  assert.equal((await fetch(`${base}/gone`, { redirect: "manual" })).status, 302);
});

test("PATCH rejects what create rejects, and changes nothing", async () => {
  for (const body of [
    {},
    { url: "not a url" },
    { url: "https://user:pass@example.com/" },
    { expiresAt: "Jan 1, 2030" },
    { expiresAt: "2020-01-01T00:00:00.000Z" },
  ]) {
    const res = await patch("docs", body);
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  const view = await (await fetch(`${base}/api/links/docs`)).json();
  assert.equal(view.url, "https://example.com/new%20page");
  assert.equal(view.expiresAt, "2030-01-01T00:00:00.000Z");
});

test("PATCH on an unknown code is 404; wrong method lists PATCH in Allow", async () => {
  const res = await patch("nope", { url: "https://example.com/" });
  assert.equal(res.status, 404);

  const wrong = await fetch(`${base}/api/links/docs`, { method: "POST" });
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get("allow"), "GET, PUT, PATCH, DELETE");
});
