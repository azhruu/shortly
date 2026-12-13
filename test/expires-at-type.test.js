/* Expires-at type test — kept in its own file so it runs in a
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

test("a non-string expiresAt is a 400, not silently coerced by new Date()", async () => {
  // url and alias must be strings, but expiresAt was passed straight
  // to new Date(), which coerces other types: a numeric timestamp
  // and a one-element array were both accepted and stored even
  // though neither is the documented ISO 8601 string.
  for (const expiresAt of [1893456000000, ["2030-01-01T00:00:00.000Z"], true, {}]) {
    const res = await postShorten({ url: "https://example.com/typed", expiresAt });
    assert.equal(res.status, 400, `expiresAt ${JSON.stringify(expiresAt)}`);
    assert.match((await res.json()).error, /valid ISO 8601/);
  }

  // Nothing was stored for the rejected creates.
  const links = await (await fetch(`${base}/api/links`)).json();
  assert.equal(links.length, 0);

  // A proper ISO string, and null for "never expires", still work.
  const ok = await postShorten({
    url: "https://example.com/typed",
    expiresAt: "2030-01-01T00:00:00.000Z",
  });
  assert.equal(ok.status, 201);
  assert.equal((await ok.json()).expiresAt, "2030-01-01T00:00:00.000Z");

  const forever = await postShorten({ url: "https://example.com/forever", expiresAt: null });
  assert.equal(forever.status, 201);
  assert.equal((await forever.json()).expiresAt, null);
});
