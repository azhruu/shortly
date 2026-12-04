/* Non-object JSON body test — kept in its own file so it runs in a
   separate process with a fresh server: the POST /api/shorten rate
   limit (30 per minute per IP) is shared by every test in one file,
   and api.test.js already uses 29 of those 30 slots. */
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

test("a non-object JSON body returns 400 and the server stays up", async () => {
  // `null`, a number, a string or an array all parse as valid JSON,
  // but reading body.url on `null` threw a TypeError that used to
  // crash the server process (uncaught, inside the request handler).
  // Every non-object body must be a 400 instead, and the server must
  // still be serving afterwards.
  for (const raw of ["null", "42", '"just a string"', "[1, 2]"]) {
    const res = await fetch(`${base}/api/shorten`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: raw,
    });
    assert.equal(res.status, 400, `expected 400 for body ${raw}`);
    assert.match((await res.json()).error, /JSON object/);
  }
  const created = await fetch(`${base}/api/shorten`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://example.com/still-alive" }),
  });
  assert.equal(created.status, 201);
});
