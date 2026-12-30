/* Unknown-field test — kept in its own file so it runs in a separate
   process with a fresh server and store.
   A field the API does not know (a typo like "expiry" for
   "expiresAt") is a 400 naming the field, not silently ignored:
   ignoring it would create a never-expiring link where an expiring
   one was meant, while reporting success. */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shortly-test-"));
process.env.DATA_FILE = path.join(tmpDir, "data.json");
fs.writeFileSync(process.env.DATA_FILE, JSON.stringify({
  docs: { url: "https://example.com/old", clicks: 7, created: "2026-01-01T00:00:00.000Z", expiresAt: null },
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

function send(method, pathName, body) {
  return fetch(`${base}${pathName}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("create with an unknown field is 400 and creates nothing", async () => {
  const res = await send("POST", "/api/shorten", {
    url: "https://example.com/",
    expiry: "2030-01-01T00:00:00.000Z",
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /unknown field "expiry"/);
  assert.match(body.error, /url, alias, expiresAt/);

  const list = await (await fetch(`${base}/api/links`)).json();
  assert.deepEqual(list.map((l) => l.code), ["docs"]);
});

test("create with only known fields still works", async () => {
  const res = await send("POST", "/api/shorten", {
    url: "https://example.com/",
    alias: "known-fields",
    expiresAt: null,
  });
  assert.equal(res.status, 201);
});

test("PUT and PATCH with an unknown field are 400 and change nothing", async () => {
  for (const method of ["PUT", "PATCH"]) {
    const res = await send(method, "/api/links/docs", {
      url: "https://example.com/new",
      clicks: 999,
    });
    assert.equal(res.status, 400, method);
    assert.match((await res.json()).error, /unknown field "clicks"/);
  }
  const view = await (await fetch(`${base}/api/links/docs`)).json();
  assert.equal(view.url, "https://example.com/old");
  assert.equal(view.clicks, 7);
});

test("update with only an unknown field names it, not 'nothing to update'", async () => {
  const res = await send("PATCH", "/api/links/docs", { alias: "renamed" });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /unknown field "alias"/);
});
