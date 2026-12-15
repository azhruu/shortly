/* Expires-at format test — kept in its own file so it runs in a
   separate process with a fresh server: the POST /api/shorten rate
   limit (30 per minute per IP) is shared by every test in one file,
   and api.test.js already uses nearly all of those slots. */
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

test("a non-ISO expiresAt string is a 400, not parsed loosely by new Date()", async () => {
  // expiresAt is documented as ISO 8601, but new Date() also accepts
  // loose formats whose meaning depends on timezone/locale, and it
  // silently rolls impossible dates over: "2030-02-30" used to be
  // stored as 2 March, so the link expired on the wrong day.
  for (const expiresAt of [
    "Jan 1, 2030",
    "01/01/2030",
    "2030",
    "2030-02-30T00:00:00Z",
    "2030-13-01T00:00:00Z",
    "2030-01-01T25:00:00Z",
  ]) {
    const res = await postShorten({ url: "https://example.com/format", expiresAt });
    assert.equal(res.status, 400, `expiresAt ${expiresAt}`);
    assert.match((await res.json()).error, /valid ISO 8601/);
  }

  // Nothing was stored for the rejected creates.
  const links = await (await fetch(`${base}/api/links`)).json();
  assert.equal(links.length, 0);

  // Real ISO forms still work: a date only, and a time with offset.
  const dateOnly = await postShorten({
    url: "https://example.com/date-only",
    expiresAt: "2030-01-01",
  });
  assert.equal(dateOnly.status, 201);
  assert.equal((await dateOnly.json()).expiresAt, "2030-01-01T00:00:00.000Z");

  const withOffset = await postShorten({
    url: "https://example.com/with-offset",
    expiresAt: "2030-01-01T05:00:00+05:00",
  });
  assert.equal(withOffset.status, 201);
  assert.equal((await withOffset.json()).expiresAt, "2030-01-01T00:00:00.000Z");

  const forever = await postShorten({ url: "https://example.com/forever", expiresAt: null });
  assert.equal(forever.status, 201);
  assert.equal((await forever.json()).expiresAt, null);
});
