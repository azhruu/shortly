/* Embedded-credentials test — kept in its own file so it runs in a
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

test("a target URL with embedded credentials is rejected with 400", async () => {
  // The stored target is handed back by the list and stats endpoints
  // and in the redirect's Location header, so accepting
  // https://user:pass@host/ would publish the password.
  for (const url of [
    "https://user:secret@example.com/",
    "https://user@example.com/",
    "http://:secret@example.com/",
  ]) {
    const res = await postShorten({ url });
    assert.equal(res.status, 400, `expected 400 for ${url}`);
    assert.match((await res.json()).error, /must not contain credentials/);
  }
  // Nothing was stored, and a plain URL still works.
  assert.deepEqual(await (await fetch(`${base}/api/links`)).json(), []);
  const created = await postShorten({ url: "https://example.com/plain" });
  assert.equal(created.status, 201);
});
