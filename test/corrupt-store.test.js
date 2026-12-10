/* Shortly corrupt-store test — node:test, zero dependencies.
   Spawns the real server as a child process (load() runs at require
   time, so an in-process import cannot start from a corrupt file),
   with a damaged data.json in place, and checks the server starts on
   an empty store instead of silently wiping the file: the damaged
   store is moved aside for inspection and a warning is logged.
   Run with: npm test */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const net = require("node:net");

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

async function startServer(tmpDir, dataFile) {
  const port = await freePort();
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(port), DATA_FILE: dataFile },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  await new Promise((resolve, reject) => {
    let stdout = "";
    const timer = setTimeout(() => reject(new Error("server did not start in time")), 10000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (/Shortly listening on /.test(stdout)) { clearTimeout(timer); resolve(); }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early with code ${code}: ${stderr}`));
    });
  });
  return { child, port, getStderr: () => stderr };
}

function getJson(pathname, port) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path: pathname, agent: false }, (res) => {
      let body = "";
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
    });
    req.on("error", reject);
    req.setTimeout(5000, () => req.destroy(new Error("request timed out")));
  });
}

test("a corrupt store is moved aside, not silently discarded", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shortly-corrupt-"));
  const dataFile = path.join(tmpDir, "data.json");
  // A truncated write (or a bad hand-edit) leaves half a JSON object.
  const damaged = '{"abc123":{"url":"https://example.com/kept"';
  fs.writeFileSync(dataFile, damaged);
  const { child, port, getStderr } = await startServer(tmpDir, dataFile);

  try {
    // The server still starts and serves, on an empty store.
    const health = await getJson("/health", port);
    assert.equal(health.status, 200);
    assert.equal(health.body.links, 0);

    // The damaged file was moved aside, byte-for-byte, instead of
    // being overwritten by the next persist.
    const leftovers = fs.readdirSync(tmpDir).filter((name) => name.startsWith("data.json.corrupt-"));
    assert.equal(leftovers.length, 1);
    assert.equal(fs.readFileSync(path.join(tmpDir, leftovers[0]), "utf8"), damaged);
    assert.equal(fs.existsSync(dataFile), false);

    // The operator is told, on stderr, what happened and where the
    // damaged store went.
    assert.match(getStderr(), /cannot parse store/);
    assert.match(getStderr(), /moved aside to/);

    // New links still work after the rescue: the store is usable.
    const created = await fetch(`http://127.0.0.1:${port}/api/shorten`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/after-rescue" }),
    });
    assert.equal(created.status, 201);
    assert.equal(JSON.parse(fs.readFileSync(dataFile, "utf8")).abc123, undefined);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("a store that parses but is not an object is moved aside too", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shortly-corrupt-"));
  const dataFile = path.join(tmpDir, "data.json");
  fs.writeFileSync(dataFile, '["not", "a", "store"]');
  const { child, port, getStderr } = await startServer(tmpDir, dataFile);

  try {
    const health = await getJson("/health", port);
    assert.equal(health.status, 200);
    assert.equal(health.body.links, 0);

    const leftovers = fs.readdirSync(tmpDir).filter((name) => name.startsWith("data.json.corrupt-"));
    assert.equal(leftovers.length, 1);
    assert.equal(fs.readFileSync(path.join(tmpDir, leftovers[0]), "utf8"), '["not", "a", "store"]');
    assert.match(getStderr(), /not a JSON object/);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("invalid entries are dropped at load, valid links around them kept", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shortly-corrupt-"));
  const dataFile = path.join(tmpDir, "data.json");
  // A store that parses fine but holds entries that are not links:
  // null and a bare string used to crash /health outright (isExpired
  // reading .expiresAt of null), and a non-URL target could never
  // redirect. The one real link must survive all three.
  fs.writeFileSync(dataFile, JSON.stringify({
    good: { url: "https://example.com/kept", clicks: 2, created: "2026-01-01T00:00:00.000Z", expiresAt: null },
    badnull: null,
    badstring: "https://example.com/not-an-entry",
    badurl: { url: "not a url", clicks: 0 },
  }));
  const { child, port, getStderr } = await startServer(tmpDir, dataFile);

  try {
    const health = await getJson("/health", port);
    assert.equal(health.status, 200);
    assert.equal(health.body.links, 1);

    const list = await getJson("/api/links", port);
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.map((entry) => entry.code), ["good"]);

    // The surviving link still redirects, and the operator was told
    // which codes were dropped.
    const redirect = await fetch(`http://127.0.0.1:${port}/good`, { redirect: "manual" });
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get("location"), "https://example.com/kept");
    assert.match(getStderr(), /dropped 3 invalid link\(s\)/);
    assert.match(getStderr(), /badnull/);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
