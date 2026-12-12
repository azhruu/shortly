/* Null-expiry test — kept in its own file so it runs in a separate
   process with a fresh server: the POST /api/shorten rate limit
   (30 per minute per IP) is shared by every test in one file, and
   api.test.js already uses nearly all of those slots. */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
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

function postShorten(body) {
  return fetch(`${base}/api/shorten`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("expiresAt: null creates a link that never expires", async () => {
  // The stats and create responses report expiresAt as null for a
  // link with no expiry, so a client round-tripping that value back
  // into a create must not get a 400 for the server's own output
  // (new Date(null) is the epoch, hence "must be in the future").
  const res = await postShorten({ url: "https://example.com/forever", expiresAt: null });
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal(created.expiresAt, null);

  const stats = await (await fetch(`${base}/api/links/${created.code}`)).json();
  assert.equal(stats.expiresAt, null);
  assert.equal(stats.expired, false);

  const redirect = await fetch(`${base}/${created.code}`, { redirect: "manual" });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), "https://example.com/forever");

  // A genuinely invalid expiry is still a 400.
  const bad = await postShorten({ url: "https://example.com/bad", expiresAt: "not-a-date" });
  assert.equal(bad.status, 400);
});
