/* Empty expired-filter test — kept in its own file so it runs in a
   separate process with a fresh server and store. */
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

test("blank expired filter lists everything instead of returning 400", async () => {
  const created = await fetch(`${base}/api/shorten`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://example.com/live", alias: "live-one" }),
  });
  assert.equal(created.status, 201);

  // A filter control left unselected sends the parameter empty (or
  // with no value at all) — the same "not set" as a blank alias or
  // expiresAt on create, so it means "no filter", not a 400.
  for (const query of ["?expired=", "?expired", "?expired=%20%20"]) {
    const res = await fetch(`${base}/api/links${query}`);
    assert.equal(res.status, 200, query);
    const links = await res.json();
    assert.deepEqual(links.map((link) => link.code), ["live-one"], query);
  }

  // A real value still filters, and a padded or unknown value is
  // still a 400 — only a wholly blank filter counts as "not set".
  const live = await fetch(`${base}/api/links?expired=false`);
  assert.equal(live.status, 200);
  assert.deepEqual((await live.json()).map((link) => link.code), ["live-one"]);

  const dead = await fetch(`${base}/api/links?expired=true`);
  assert.equal(dead.status, 200);
  assert.deepEqual(await dead.json(), []);

  for (const query of ["?expired=%20true", "?expired=yes"]) {
    const bad = await fetch(`${base}/api/links${query}`);
    assert.equal(bad.status, 400, query);
    assert.match((await bad.json()).error, /expired filter must be/);
  }
});
