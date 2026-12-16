/* Empty alias test — kept in its own file so it runs in a separate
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

test("empty or whitespace-only alias generates a code instead of returning 400", async () => {
  // A form field left blank sends "" (the landing page omits the
  // field, but other clients send it as-is) — the same "not set" as
  // alias: null, which already generates a code.
  for (const alias of ["", "   ", "\t"]) {
    const res = await postShorten({ url: "https://example.com/blank-alias", alias });
    assert.equal(res.status, 201, `alias ${JSON.stringify(alias)}`);
    const created = await res.json();
    assert.match(created.code, /^[A-Za-z0-9]{6}$/);

    const redirect = await fetch(`${base}/${created.code}`, { redirect: "manual" });
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get("location"), "https://example.com/blank-alias");
  }

  // A real alias still works, and one with stray spaces is still a
  // 400 — only a wholly blank field counts as "not set".
  const aliased = await postShorten({ url: "https://example.com/aliased", alias: "my-link" });
  assert.equal(aliased.status, 201);
  assert.equal((await aliased.json()).code, "my-link");

  for (const alias of [" my-link", "my-link ", "my link"]) {
    const bad = await postShorten({ url: "https://example.com/bad", alias });
    assert.equal(bad.status, 400, `alias ${JSON.stringify(alias)}`);
    assert.match((await bad.json()).error, /alias must be/);
  }
});
