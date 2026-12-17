/* Empty expiry test — kept in its own file so it runs in a separate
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

test("empty or whitespace-only expiresAt means never expires instead of returning 400", async () => {
  // A date field left blank sends "" (the landing page omits the
  // field, but other clients send it as-is) — the same "not set" as
  // expiresAt: null, which already means "never expires".
  for (const expiresAt of ["", "   ", "\t"]) {
    const res = await postShorten({ url: "https://example.com/blank-expiry", expiresAt });
    assert.equal(res.status, 201, `expiresAt ${JSON.stringify(expiresAt)}`);
    const created = await res.json();
    assert.equal(created.expiresAt, null);

    const stats = await (await fetch(`${base}/api/links/${created.code}`)).json();
    assert.equal(stats.expiresAt, null);
    assert.equal(stats.expired, false);

    const redirect = await fetch(`${base}/${created.code}`, { redirect: "manual" });
    assert.equal(redirect.status, 302);
  }

  // A real date still works, and one with stray spaces is still a
  // 400 — only a wholly blank field counts as "not set".
  const dated = await postShorten(
    { url: "https://example.com/dated", expiresAt: "2030-01-01T00:00:00.000Z" });
  assert.equal(dated.status, 201);
  assert.equal((await dated.json()).expiresAt, "2030-01-01T00:00:00.000Z");

  for (const expiresAt of [" 2030-01-01", "2030-01-01 "]) {
    const bad = await postShorten({ url: "https://example.com/bad", expiresAt });
    assert.equal(bad.status, 400, `expiresAt ${JSON.stringify(expiresAt)}`);
    assert.match((await bad.json()).error, /expiresAt must be/);
  }
});
