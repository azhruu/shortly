/* Prototype-alias test — kept in its own file so it runs in a
   separate process with a fresh server, like the other small suites.
   The link store has no prototype: inherited Object names must not
   look like links (GET /constructor used to find Object's
   constructor and crash the server on its missing url), and
   "__proto__" must work as an ordinary alias that persists,
   instead of silently setting the store's prototype. */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shortly-test-"));
const dataFile = path.join(tmpDir, "data.json");
process.env.DATA_FILE = dataFile;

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

async function postShorten(body) {
  return fetch(`${base}/api/shorten`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("inherited Object names are 404, not phantom links, and the server stays up", async () => {
  for (const code of ["constructor", "toString", "hasOwnProperty", "valueOf", "__proto__"]) {
    const res = await fetch(`${base}/${code}`, { redirect: "manual" });
    assert.equal(res.status, 404, `GET /${code}`);
    await res.text();
    const stats = await fetch(`${base}/api/links/${code}`);
    assert.equal(stats.status, 404, `GET /api/links/${code}`);
    await stats.text();
  }
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).links, 0);
});

test('"__proto__" and "constructor" are usable aliases that persist', async () => {
  for (const alias of ["__proto__", "constructor"]) {
    const created = await postShorten({ url: `https://example.com/${alias}`, alias });
    assert.equal(created.status, 201, `create alias ${alias}`);
    assert.equal((await created.json()).code, alias);

    const redirect = await fetch(`${base}/${alias}`, { redirect: "manual" });
    assert.equal(redirect.status, 302, `GET /${alias}`);
    assert.equal(redirect.headers.get("location"), `https://example.com/${alias}`);
    await redirect.text();
  }

  // Both are real own keys in the store on disk, so they survive a
  // restart instead of vanishing with the process.
  const stored = JSON.parse(fs.readFileSync(dataFile, "utf8"));
  assert.deepEqual(Object.keys(stored).sort(), ["__proto__", "constructor"]);
  assert.equal(stored["__proto__"].url, "https://example.com/__proto__");

  const list = await (await fetch(`${base}/api/links`)).json();
  assert.deepEqual(list.map((entry) => entry.code).sort(), ["__proto__", "constructor"]);

  // And they delete like any other link.
  const deleted = await fetch(`${base}/api/links/__proto__`, { method: "DELETE" });
  assert.equal(deleted.status, 200);
  await deleted.text();
  assert.equal((await fetch(`${base}/__proto__`, { redirect: "manual" })).status, 404);
});
