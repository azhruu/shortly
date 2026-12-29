/* Method-not-allowed test — kept in its own file so it runs in a
   separate process with a fresh server, like the other small suites.
   A known path hit with the wrong method answers 405 with an Allow
   header instead of a misleading 404; a path that matches no route
   shape at all stays 404. */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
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

test("a known path with the wrong method answers 405 with Allow", async () => {
  for (const [method, route, allow] of [
    ["PUT", "/api/shorten", "POST"],
    ["GET", "/api/shorten", "POST"],
    ["POST", "/health", "GET"],
    ["POST", "/", "GET"],
    ["DELETE", "/api/links", "GET"],
    ["PUT", "/api/links/expired", "GET, DELETE"],
    ["POST", "/api/links/some-code", "GET, PUT, PATCH, DELETE"],
    ["DELETE", "/api/links/some-code/qr", "GET"],
    ["POST", "/some-code", "GET, HEAD"],
  ]) {
    const res = await fetch(`${base}${route}`, { method });
    assert.equal(res.status, 405, `${method} ${route}`);
    assert.equal(res.headers.get("allow"), allow, `${method} ${route} Allow`);
    assert.match((await res.json()).error, /not allowed/);
  }
});

test("an unknown path stays 404, whatever the method", async () => {
  for (const [method, route] of [
    ["GET", "/api/unknown"],
    ["PUT", "/api/unknown"],
    ["POST", "/no/such/path"],
    ["DELETE", "/api/links/a/b"],
  ]) {
    const res = await fetch(`${base}${route}`, { method });
    assert.equal(res.status, 404, `${method} ${route}`);
    await res.text();
  }
});

test("HEAD on a GET-only route is 405 with headers only, no body", async () => {
  // Raw http, not fetch: fetch hides a HEAD body, so only the wire
  // bytes prove none was sent.
  const { status, headers, body } = await new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: server.address().port, path: "/api/links", method: "HEAD" },
      (res) => {
        let data = "";
        res.on("data", (c) => { data += c; });
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      });
    req.on("error", reject);
    req.end();
  });
  assert.equal(status, 405);
  assert.equal(headers.allow, "GET");
  assert.equal(body, "");
});

test("the right methods still work after the 405 handling", async () => {
  const created = await fetch(`${base}/api/shorten`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://example.com/still-works" }),
  });
  assert.equal(created.status, 201);
  const { code } = await created.json();
  const stats = await fetch(`${base}/api/links/${code}`);
  assert.equal(stats.status, 200);
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
});
