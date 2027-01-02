/* Shortly — a tiny URL shortener API in pure Node.js. No dependencies. */
"use strict";

const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { qrSvg } = require("./qr");

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "data.json");
const BASE = process.env.BASE_URL || `http://localhost:${PORT}`;

let links = load();

/* The store has no prototype. On a plain object, inherited names
   look like links that were never created: GET /constructor found
   Object's constructor, read its (missing) url and crashed the
   server putting undefined in the Location header, while creating
   the alias "__proto__" silently set the store's prototype instead
   of storing a link — it redirected until restart, then vanished,
   because JSON.stringify never saw it. A null-prototype object
   makes every code an ordinary own key: unknown codes miss, and
   "__proto__"/"constructor" are usable aliases like any other. */
function emptyStore() { return Object.create(null); }

/* A missing store is a first run, so it starts empty with no fuss. A
   store that exists but cannot be read or parsed is different: the old
   load() silently returned {} for that too, and the next persist()
   would overwrite the corrupt file — every link lost, with nothing
   left to recover. Instead the damaged file is moved aside to
   data.json.corrupt-<timestamp> (same directory, so the rename always
   works) and a warning goes to stderr, so the operator can inspect
   or repair it while the server keeps running on an empty store. A
   store that parses but is not a plain object (an array, a number)
   counts as corrupt the same way: links[code] lookups would silently
   misbehave on it. */
function load() {
  let raw;
  try {
    raw = fs.readFileSync(DATA_FILE, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return emptyStore();   // first run: no store yet
    console.error(`Shortly: cannot read store ${DATA_FILE}: ${err.message}; starting empty`);
    return emptyStore();
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return quarantineCorrupt(`cannot parse store ${DATA_FILE}: ${err.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return quarantineCorrupt(`store ${DATA_FILE} is not a JSON object`);
  }
  return Object.assign(emptyStore(), dropInvalidEntries(parsed));
}

/* A store can parse as an object yet hold entries that are not links
   at all — a hand-edit or a partial migration leaving {"abc": null}
   or {"abc": "https://..."} behind. Every route assumes an entry is
   an object with a url, so one such entry used to crash the server
   on the first /health or list request (isExpired reading
   .expiresAt of null). Entries that cannot be links are dropped at
   load with a stderr warning naming their codes, while the valid
   links around them are kept — quarantining the whole store over
   one bad entry would lose good links for no reason. */
function dropInvalidEntries(store) {
  const dropped = [];
  for (const [code, entry] of Object.entries(store)) {
    if (!isValidEntry(code, entry)) { dropped.push(code); delete store[code]; continue; }
    // Normalise survivors the way the create handler stores them, so
    // a hand-edited url with an embedded newline can never reach a
    // Location header raw, and a missing click count starts at 0
    // instead of turning into NaN on the first visit.
    entry.url = new URL(entry.url).href;
    if (entry.clicks === undefined) entry.clicks = 0;
  }
  if (dropped.length > 0) {
    console.error(
      `Shortly: dropped ${dropped.length} invalid link(s) from store ${DATA_FILE}: ${dropped.join(", ")}`);
  }
  return store;
}

function isValidEntry(code, entry) {
  if (!/^[A-Za-z0-9_-]{1,30}$/.test(code)) return false;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  if (typeof entry.url !== "string") return false;
  let parsed;
  try { parsed = new URL(entry.url); } catch { return false; }
  if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) return false;
  if (entry.clicks !== undefined &&
      (typeof entry.clicks !== "number" || !Number.isFinite(entry.clicks) || entry.clicks < 0)) {
    return false;
  }
  if (entry.expiresAt !== undefined && entry.expiresAt !== null &&
      isNaN(new Date(entry.expiresAt).getTime())) {
    return false;
  }
  return true;
}

function quarantineCorrupt(reason) {
  const backup = `${DATA_FILE}.corrupt-${Date.now()}`;
  try {
    fs.renameSync(DATA_FILE, backup);
    console.error(`Shortly: ${reason}; moved aside to ${backup}, starting empty`);
  } catch (err) {
    console.error(`Shortly: ${reason}; could not move it aside (${err.message}), starting empty`);
  }
  return emptyStore();
}
/* Persistence is atomic: the store is written to a temp file and then
   renamed over data.json, so a crash (or a killed process) mid-write
   can never leave a half-written data.json behind. A truncated store
   would make load() fall back to {} on the next start and silently
   lose every link; with the rename, the file on disk is always either
   the old complete store or the new one, and no stray temp file is
   left behind on the happy path. A failed write (disk full, read-only
   volume, missing parent directory) used to throw inside the request
   handler and crash the whole server process — the same class of bug
   as the %zz link-code crash. Instead persist() returns false and
   logs the failure to stderr, so the server keeps serving: the create
   handler rolls the link back and answers 500, while click counts
   and deletes still answer from the in-memory state the running
   server serves, with the failed write visible to the operator. */
function persist() {
  const tmp = DATA_FILE + ".tmp";
  try {
    fs.writeFileSync(tmp, JSON.stringify(links, null, 2));
    fs.renameSync(tmp, DATA_FILE);
  } catch (err) {
    console.error(`Shortly: cannot persist store ${DATA_FILE}: ${err.message}`);
    return false;
  }
  return true;
}

/* Short codes are drawn with crypto.randomInt, not Math.random:
   Math.random is predictable, so an attacker who saw a few codes
   could guess the next one and enumerate other people's links. */
function makeCode() {
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let code;
  do {
    code = "";
    for (let i = 0; i < 6; i++) code += chars[crypto.randomInt(chars.length)];
  } while (links[code]);
  return code;
}

/* Input hardening: a short-link request is tiny by nature, so oversized
   bodies and absurdly long URLs are rejected up front instead of being
   stored or parsed. */
const MAX_BODY_BYTES = 64 * 1024;   // 64 KiB JSON body
const MAX_URL_LENGTH = 2048;        // characters

/* Custom aliases: 1-30 chars of letters, digits, _ or -. Reserved words
   (api, and anything starting with it) stay free for the API routes;
   "expired" is reserved too, so it can never clash with the bulk
   purge endpoint DELETE /api/links/expired, and "health" is reserved
   so it can never shadow the GET /health endpoint — a link created
   with either alias would never redirect, because the fixed route
   is matched first. */
const ALIAS_RE = /^[A-Za-z0-9_-]{1,30}$/;
const RESERVED = new Set(["api", "expired", "health"]);
function aliasError(alias) {
  if (typeof alias !== "string" || !ALIAS_RE.test(alias)) {
    return "alias must be 1-30 characters: letters, digits, _ or -";
  }
  if (RESERVED.has(alias.toLowerCase())) return `alias "${alias}" is reserved`;
  if (links[alias]) return `alias "${alias}" is already in use`;
  return null;
}

function isExpired(entry) {
  return !!entry.expiresAt && Date.now() >= new Date(entry.expiresAt).getTime();
}

/* expiresAt is documented as ISO 8601, but new Date() also parses
   loose formats ("Jan 1, 2030", "01/01/2030", a bare "2030") whose
   meaning depends on the server's timezone and locale conventions,
   and it silently rolls impossible dates over ("2030-02-30" becomes
   2 March) — so a link could expire on a different day than the one
   its creator asked for. Only a real ISO 8601 date (optionally with
   a time and offset) is accepted, and every component must be in
   range, February's length included. Returns null for anything else. */
const ISO_DATE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/;
function parseIsoDate(value) {
  const m = ISO_DATE_RE.exec(value);
  if (!m) return null;
  const [, year, month, day, hour, minute, second, offset] = m;
  const y = Number(year), mo = Number(month), d = Number(day);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth[mo - 1]) return null;
  if (hour !== undefined &&
      (Number(hour) > 23 || Number(minute) > 59 ||
       (second !== undefined && Number(second) > 59))) return null;
  if (offset && offset !== "Z") {
    const [oh, om] = offset.slice(1).split(":").map(Number);
    if (oh > 14 || om > 59 || (oh === 14 && om !== 0)) return null;
  }
  const when = new Date(value);
  return isNaN(when.getTime()) ? null : when;
}

/* Target-URL validation, shared by create and update so the two can
   never drift apart: a string within the length cap, http(s) only,
   no embedded credentials (the stored target is handed back by the
   list/stats endpoints and the redirect's Location header, so a
   password in it would be published). Returns the parsed, normalised
   href — the URL parser silently strips tabs and newlines, and
   storing the raw input could put a raw newline into a Location
   header and crash the server with ERR_INVALID_CHAR on the first
   visit; the href is always header-safe. */
function checkTarget(value) {
  if (typeof value !== "string") return { error: "url must be a string" };
  if (value.length > MAX_URL_LENGTH) {
    return { error: `url must be ${MAX_URL_LENGTH} characters or less` };
  }
  let parsed;
  try { parsed = new URL(value); } catch { return { error: "invalid URL" }; }
  if (!/^https?:$/.test(parsed.protocol)) {
    return { error: "only http/https URLs are allowed" };
  }
  if (parsed.username || parsed.password) {
    return { error: "url must not contain credentials" };
  }
  return { url: parsed.href };
}

/* Expiry validation, shared by create and update: an explicit null
   or a blank string (a date field left blank) means "never expires",
   matching the null the stats endpoint reports; anything else must
   be a real ISO 8601 date in the future — a non-string is never
   silently coerced by new Date(). */
function checkExpiresAt(value) {
  if (value === null || (typeof value === "string" && value.trim() === "")) {
    return { expiresAt: null };
  }
  if (typeof value !== "string") {
    return { error: "expiresAt must be a valid ISO 8601 date" };
  }
  const when = parseIsoDate(value);
  if (!when) return { error: "expiresAt must be a valid ISO 8601 date" };
  if (when.getTime() <= Date.now()) return { error: "expiresAt must be in the future" };
  return { expiresAt: when.toISOString() };
}

/* Link codes come from the URL path, so decode them defensively: a
   malformed percent-escape (e.g. %zz) makes decodeURIComponent throw,
   and an uncaught throw inside a request handler kills the whole
   server process. Returning null lets the route answer 400 instead. */
function safeDecode(text) {
  try { return decodeURIComponent(text); }
  catch { return null; }
}

/* Rate limiting: a fixed window per IP on POST /api/shorten, so one
   client cannot flood the store with links. 30 creates a minute is
   plenty for a human; clients over the cap get a 429 with Retry-After. */
const RATE_LIMIT_WINDOW_MS = 60 * 1000;  // 1 minute
const RATE_LIMIT_MAX = 30;               // requests per window per IP
const rateLimits = new Map();            // ip -> { count, windowStart }

function rateLimited(ip) {
  const now = Date.now();
  let entry = rateLimits.get(ip);
  if (!entry || now - entry.windowStart >= RATE_LIMIT_WINDOW_MS) {
    entry = { count: 0, windowStart: now };
    rateLimits.set(ip, entry);
  }
  // Drop entries from IPs that have gone quiet, so the map stays small.
  if (rateLimits.size > 1000) {
    for (const [key, value] of rateLimits) {
      if (now - value.windowStart >= RATE_LIMIT_WINDOW_MS) rateLimits.delete(key);
    }
  }
  entry.count++;
  if (entry.count > RATE_LIMIT_MAX) {
    return Math.ceil((entry.windowStart + RATE_LIMIT_WINDOW_MS - now) / 1000);
  }
  return 0;
}

/* Every response carries X-Content-Type-Options: nosniff, so a
   browser never MIME-sniffs a reply into a different type than the
   Content-Type says — most importantly the QR SVG (image/svg+xml),
   which must never be reinterpreted as HTML and run as a page, and
   the JSON error bodies, which must never be sniffed as HTML either.
   The header is set here in send() so every JSON/HTML/SVG answer
   gets it, and on the three raw writeHead calls in the HEAD redirect
   branch below, which bypass send(). */
function send(res, status, body, type = "application/json", extraHeaders = {}) {
  res.writeHead(status, { "Content-Type": type, "X-Content-Type-Options": "nosniff", ...extraHeaders });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}

/* Read a JSON request body with the size cap, shared by create and
   update: oversized bodies answer 413, unparsable ones 400, and a
   body that parses but is not an object (`null`, a number, a string,
   an array) is a 400 too — reading fields off `null` would throw
   inside the handler and kill the whole server process. */
function readJsonBody(req, res, onBody) {
  let raw = "";
  let size = 0;
  let tooBig = false;
  req.on("data", (c) => {
    if (tooBig) return;
    size += c.length;
    if (size > MAX_BODY_BYTES) {
      tooBig = true;
      send(res, 413, { error: `request body must be ${MAX_BODY_BYTES} bytes or less` });
      req.destroy();
      return;
    }
    raw += c;
  });
  req.on("end", () => {
    if (tooBig) return;
    let body;
    try { body = JSON.parse(raw); } catch { return send(res, 400, { error: "invalid JSON body" }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return send(res, 400, { error: "request body must be a JSON object" });
    }
    onBody(body);
  });
}

/* Unknown fields in a create/update body are a 400 naming the field,
   not silently ignored: a client that sends "expiry" instead of
   "expiresAt" (or "clicks" on an update, hoping to set the count)
   otherwise gets a success for a link that does not do what they
   asked — a never-expiring link where an expiring one was meant.
   Returns the error message, or null when every field is known. */
function unknownFieldError(body, allowed) {
  for (const field of Object.keys(body)) {
    if (!allowed.includes(field)) {
      return `unknown field "${field}" (allowed: ${allowed.join(", ")})`;
    }
  }
  return null;
}

/* The per-link view the stats endpoint reports; the update endpoint
   answers with the same shape, so a client sees the link exactly as
   a stats read would show it after the change. */
function linkView(code, entry) {
  return {
    code,
    url: entry.url,
    shortUrl: `${BASE}/${code}`,
    clicks: entry.clicks,
    created: entry.created,
    expiresAt: entry.expiresAt || null,
    expired: isExpired(entry),
    lastClicked: entry.lastClicked || null,
  };
}

const landing = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Shortly</title>
<style>body{font-family:system-ui;background:#0d1117;color:#e6edf3;display:grid;place-items:center;min-height:100vh;margin:0}
form{background:#161b22;border:1px solid #30363d;border-radius:12px;padding:28px;width:min(480px,90vw)}
input,button{width:100%;padding:10px;margin-top:10px;border-radius:8px;border:1px solid #30363d;background:#0d1117;color:#e6edf3}
button{background:#58a6ff;color:#fff;font-weight:700;cursor:pointer}#out{margin-top:14px;word-break:break-all}</style></head>
<body><form id="f"><h1>🔗 Shortly</h1><p>Paste a long URL, get a short link.</p>
<input id="u" placeholder="https://example.com/a/very/long/link" maxlength="2048" required>
<input id="a" placeholder="Custom alias (optional, e.g. my-link)">
<input id="e" type="datetime-local" title="Optional expiry — leave blank and the link never expires">
<button>Shorten</button><div id="out"></div></form>
<script>f.onsubmit=async ev=>{ev.preventDefault();const body={url:u.value};if(a.value.trim())body.alias=a.value.trim();
if(e.value)body.expiresAt=new Date(e.value).toISOString();
const r=await fetch('/api/shorten',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
const d=await r.json();
if(!d.shortUrl){out.textContent=d.error||'Error';return;}
out.innerHTML='Short link: <a href="'+d.shortUrl+'" style="color:#58a6ff">'+d.shortUrl+'</a><br><button id="qrbtn" type="button">Show QR code</button><div id="qr"></div>';
const b=document.getElementById('qrbtn');
b.onclick=async()=>{const q=await fetch('/api/links/'+d.code+'/qr');
if(!q.ok){document.getElementById('qr').textContent='Could not load QR code';return;}
document.getElementById('qr').innerHTML=await q.text()+'<br><a href="/api/links/'+d.code+'/qr" download="'+d.code+'-qr.svg" style="color:#58a6ff">Download SVG</a>';
b.remove();};}</script>
</body></html>`;

const server = http.createServer((req, res) => {
  /* The request target is parsed up front, and a malformed one (e.g.
     an absolute-form target like http://%zz/ from a proxy or a
     fuzzer) makes new URL throw — an uncaught throw inside a handler
     kills the whole server process, the same class of bug as the
     %zz link-code crash. Answer 400 and keep serving instead. */
  let url;
  try {
    url = new URL(req.url, BASE);
  } catch {
    return send(res, 400, { error: "invalid request URL" });
  }

  if (req.method === "GET" && url.pathname === "/") return send(res, 200, landing, "text/html");

  /* Health check: a lightweight answer for Docker / uptime monitors,
     so they do not have to hit the link list. Reports how many links
     are stored, how many of them have expired, how many clicks they
     have taken in total (so a monitor can chart traffic without
     fetching and summing the whole list), and how long the process
     has been up (whole seconds). */
  if (req.method === "GET" && url.pathname === "/health") {
    return send(res, 200, {
      status: "ok",
      links: Object.keys(links).length,
      expiredLinks: Object.values(links).filter(isExpired).length,
      totalClicks: Object.values(links).reduce((sum, entry) => sum + (entry.clicks || 0), 0),
      uptimeSeconds: Math.floor(process.uptime()),
    });
  }

  if (req.method === "POST" && url.pathname === "/api/shorten") {
    const retryAfter = rateLimited(req.socket.remoteAddress || "unknown");
    if (retryAfter > 0) {
      return send(res, 429,
        { error: `too many requests, try again in ${retryAfter} seconds` },
        "application/json", { "Retry-After": String(retryAfter) });
    }
    readJsonBody(req, res, (body) => {
      const unknown = unknownFieldError(body, ["url", "alias", "expiresAt"]);
      if (unknown) return send(res, 400, { error: unknown });
      const target = checkTarget(body.url);
      if (target.error) return send(res, 400, { error: target.error });
      // Optional expiry: an ISO 8601 date/time in the future, or
      // null/blank for "never expires" (see checkExpiresAt). Expired
      // links answer 410 Gone instead of redirecting (see below).
      let expiresAt = null;
      if (body.expiresAt !== undefined) {
        const expiry = checkExpiresAt(body.expiresAt);
        if (expiry.error) return send(res, 400, { error: expiry.error });
        expiresAt = expiry.expiresAt;
      }
      let code;
      /* An explicit null alias means "no preference, generate one",
         the same way expiresAt: null means "never expires": clients
         that always send the field (a form state object, a typed
         request model) send null for "not set", and that used to get
         a 400 ("alias must be 1-30 characters") for a perfectly
         ordinary create. An empty or whitespace-only string is the
         same "not set" from a form field left blank (the landing
         page omits it, but other clients send the field as-is), so
         it generates a code too. Any other non-string, and a real
         alias with stray spaces, still 400s below. */
      if (body.alias !== undefined && body.alias !== null &&
          !(typeof body.alias === "string" && body.alias.trim() === "")) {
        const err = aliasError(body.alias);
        /* 409 only for a genuine string clash: a non-string alias
           like ["my-link"] coerces to that key in a lookup, but it
           is a malformed alias (400), not a taken one. */
        if (err) return send(res, typeof body.alias === "string" && links[body.alias] ? 409 : 400, { error: err });
        code = body.alias;
      } else {
        code = makeCode();
      }
      // target.url is the normalised, header-safe href (see checkTarget).
      links[code] = { url: target.url, clicks: 0, created: new Date().toISOString(), expiresAt };
      /* A failed persist must not pretend the link exists: without a
         store write it would vanish on the next restart, so the
         in-memory insert is rolled back and the client gets a 500
         instead of a 201 for a link that will not survive. */
      if (!persist()) {
        delete links[code];
        return send(res, 500, { error: "could not save link, please try again" });
      }
      return send(res, 201, { code, shortUrl: `${BASE}/${code}`, expiresAt });
    });
    return;
  }

  /* List endpoint: every entry carries its shortUrl, like the stats
     endpoint and the create response do — a client listing links
     should not have to build the URL itself from the code and BASE.
     An optional ?expired=true|false filter lists only dead or only
     live links, so a monitor can find the expired ones without
     fetching and sifting the whole store; any other value is a 400.
     A blank value (?expired= or ?expired) is "not set", the same
     way a blank alias or expiresAt is on create — a filter control
     left unselected sends the parameter empty, and that used to get
     a 400 for an ordinary list request, so it lists everything. */
  if (req.method === "GET" && url.pathname === "/api/links") {
    /* An unknown query parameter is a 400 naming it, not silently
       ignored -- the same rule as unknown fields in a create/update
       body. A typo like ?limt=10 or ?expird=true otherwise reports
       success while returning the whole unfiltered store, exactly
       what the parameter was meant to avoid. */
    const seenParams = new Set();
    for (const param of url.searchParams.keys()) {
      if (!["expired", "sort", "limit", "offset", "q"].includes(param)) {
        return send(res, 400, {
          error: `unknown query parameter "${param}" (allowed: expired, sort, limit, offset, q)`,
        });
      }
      /* A repeated parameter (?limit=1&limit=2) is ambiguous — this
         server would read the first value while other frameworks
         read the last — so it is a 400 naming the parameter, the
         same strictness as an unknown one, instead of silently
         honouring one of the two values the client sent. */
      if (seenParams.has(param)) {
        return send(res, 400, {
          error: `query parameter "${param}" must appear at most once`,
        });
      }
      seenParams.add(param);
    }
    const filter = url.searchParams.get("expired");
    if (filter !== null && filter.trim() !== "" && filter !== "true" && filter !== "false") {
      return send(res, 400, { error: "expired filter must be true or false" });
    }
    const wantExpired = filter === null || filter.trim() === "" ? null : filter === "true";
    /* An optional ?sort=clicks|created|code|lastClicked|expiresAt
       orders the list -- most-clicked first, newest first,
       alphabetically, most recently clicked first (never-clicked
       links last), or soonest to expire first (never-expiring links
       last, so a monitor can see what dies next) -- so a
       dashboard does not have to fetch and re-sort the whole store
       itself. A blank value (?sort=) is "not set", matching a blank
       expired filter, and keeps the store's insertion order; any
       other value is a 400. Ties break by code, so the order is
       deterministic even when clicks or timestamps are equal (two
       links created in the same millisecond, or a hand-edited store
       entry with no created time, which sorts as oldest). */
    const sort = url.searchParams.get("sort");
    if (sort !== null && sort.trim() !== "" &&
        sort !== "clicks" && sort !== "created" && sort !== "code" &&
        sort !== "lastClicked" && sort !== "expiresAt") {
      return send(res, 400, { error: "sort must be clicks, created, code, lastClicked or expiresAt" });
    }
    /* An optional ?limit=N caps how many entries come back, applied
       after the filter and sort below -- so ?sort=clicks&limit=10 is
       the ten most-clicked links, and a dashboard never has to fetch
       the whole store to show a top list. A blank value (?limit=) is
       "not set", matching a blank sort or expired filter, and lists
       everything; anything that is not a positive whole number
       (0, -1, 1.5, "ten", a padded " 10") is a 400. A limit larger
       than the list simply returns the whole list. */
    const limitParam = url.searchParams.get("limit");
    let limit = null;
    if (limitParam !== null && limitParam.trim() !== "") {
      if (!/^\d+$/.test(limitParam) || Number(limitParam) < 1) {
        return send(res, 400, { error: "limit must be a positive whole number" });
      }
      limit = Number(limitParam);
    }
    /* An optional ?offset=N skips that many entries, applied after
       the filter and sort and before the limit -- so
       ?sort=clicks&limit=10&offset=10 is the second page of the
       most-clicked list, and a dashboard can page through a large
       store without fetching it whole. A blank value (?offset=) is
       "not set", matching a blank limit, and starts from the first
       entry; anything that is not a non-negative whole number
       (-1, 1.5, "ten", a padded " 10") is a 400. An offset past the
       end simply returns an empty list. */
    const offsetParam = url.searchParams.get("offset");
    let offset = 0;
    if (offsetParam !== null && offsetParam.trim() !== "") {
      if (!/^\d+$/.test(offsetParam)) {
        return send(res, 400, { error: "offset must be a non-negative whole number" });
      }
      offset = Number(offsetParam);
    }
    /* An optional ?q=text searches the list: only entries whose code
       or target URL contains the text (case-insensitively) come back,
       so a dashboard with a search box need not fetch the whole store
       to find one link. A blank value (?q=) is "not set", matching a
       blank expired filter, and lists everything. The search combines
       with the expired filter and applies before sort/offset/limit,
       so X-Total-Count below counts the search matches. */
    const query = url.searchParams.get("q");
    const needle = query === null || query.trim() === "" ? null : query.toLowerCase();
    /* Each entry also reports lastClicked (null when never clicked),
       matching the stats endpoint: the field only exists on the stored
       entry after a first click, so spreading the entry alone left it
       absent for unclicked links and a client reading entry.lastClicked
       could not tell "never clicked" from an older response shape. */
    const entries = Object.entries(links).map(([code, v]) => ({
      code, ...v, shortUrl: `${BASE}/${code}`, expired: isExpired(v),
      lastClicked: v.lastClicked || null,
    })).filter((entry) =>
      (wantExpired === null || entry.expired === wantExpired) &&
      (needle === null || entry.code.toLowerCase().includes(needle) ||
       entry.url.toLowerCase().includes(needle)));
    if (sort === "clicks") {
      entries.sort((a, b) => b.clicks - a.clicks || a.code.localeCompare(b.code));
    } else if (sort === "created") {
      entries.sort((a, b) =>
        String(b.created || "").localeCompare(String(a.created || "")) ||
        a.code.localeCompare(b.code));
    } else if (sort === "code") {
      entries.sort((a, b) => a.code.localeCompare(b.code));
    } else if (sort === "lastClicked") {
      // ISO timestamps sort lexicographically; "" (never clicked)
      // is older than any real time, so unclicked links come last.
      entries.sort((a, b) =>
        String(b.lastClicked || "").localeCompare(String(a.lastClicked || "")) ||
        a.code.localeCompare(b.code));
    } else if (sort === "expiresAt") {
      // Soonest expiry first (an already-expired link's past date
      // sorts ahead of every future one); links that never expire
      // (expiresAt null) come last, ties by code.
      entries.sort((a, b) => {
        if (!a.expiresAt && !b.expiresAt) return a.code.localeCompare(b.code);
        if (!a.expiresAt) return 1;
        if (!b.expiresAt) return -1;
        return String(a.expiresAt).localeCompare(String(b.expiresAt)) ||
          a.code.localeCompare(b.code);
      });
    }
    /* X-Total-Count reports how many entries match the expired and
       search filters before offset/limit slice the page out, so a paging
       client knows how many pages there are without fetching the
       whole list just to count it. The body stays the plain array. */
    return send(res, 200, entries.slice(offset, limit === null ? undefined : offset + limit),
      "application/json", { "X-Total-Count": String(entries.length) });
  }

  /* Bulk purge of expired links: removes every link past its
     expiresAt and reports how many were dropped, so the store does
     not fill up with dead links. Nothing expired means 0 deleted.
     Checked before the single-link DELETE below, and "expired" is a
     reserved alias, so this path can never be a link code. A failed
     persist rolls the purge back and answers 500, like the create
     handler does: without a store write the "deleted" links would
     come back on the next restart, so claiming them deleted would
     be a lie the same way a 201 for an unsaved link was. */
  if (req.method === "DELETE" && url.pathname === "/api/links/expired") {
    const removed = [];
    for (const code of Object.keys(links)) {
      if (isExpired(links[code])) { removed.push([code, links[code]]); delete links[code]; }
    }
    if (removed.length > 0 && !persist()) {
      for (const [code, entry] of removed) links[code] = entry;
      return send(res, 500, { error: "could not save changes, please try again" });
    }
    return send(res, 200, { deleted: removed.length });
  }

  /* Update a link: PUT or PATCH /api/links/:code with a new target
     `url` and/or a new `expiresAt`, so a short URL that has already been
     shared (printed, posted) can be retargeted instead of abandoned
     for a fresh code. Only the fields sent change — clicks, created
     and lastClicked are kept — and validation is exactly create's
     (checkTarget / checkExpiresAt), so an update can never store a
     target or expiry a create would have rejected. Sending neither
     field is a 400, an unknown code a 404, and `expiresAt: null`
     (or blank) clears the expiry, which also revives an expired
     link. A failed persist rolls the change back and answers 500,
     like create and delete: without a store write the old target
     would be back after a restart. PATCH is accepted alongside PUT
     because the update is partial by design -- only the fields sent
     change -- so clients that follow HTTP semantics strictly (and
     reserve PUT for full replacement) can use the method that
     describes what they are doing; both run this same handler, so
     their validation and answers can never drift apart. */
  if ((req.method === "PUT" || req.method === "PATCH") && url.pathname.startsWith("/api/links/") &&
      url.pathname !== "/api/links/expired" &&
      !url.pathname.slice("/api/links/".length).includes("/")) {
    const code = safeDecode(url.pathname.slice("/api/links/".length));
    if (code === null) return send(res, 400, { error: "invalid URL encoding in link code" });
    const entry = links[code];
    if (!entry) return send(res, 404, { error: "link not found" });
    readJsonBody(req, res, (body) => {
      const unknown = unknownFieldError(body, ["url", "expiresAt"]);
      if (unknown) return send(res, 400, { error: unknown });
      if (body.url === undefined && body.expiresAt === undefined) {
        return send(res, 400, { error: "nothing to update: send url and/or expiresAt" });
      }
      let target = null;
      if (body.url !== undefined) {
        target = checkTarget(body.url);
        if (target.error) return send(res, 400, { error: target.error });
      }
      let expiry = null;
      if (body.expiresAt !== undefined) {
        expiry = checkExpiresAt(body.expiresAt);
        if (expiry.error) return send(res, 400, { error: expiry.error });
      }
      const before = { url: entry.url, expiresAt: entry.expiresAt };
      if (target) entry.url = target.url;
      if (expiry) entry.expiresAt = expiry.expiresAt;
      if (!persist()) {
        entry.url = before.url;
        entry.expiresAt = before.expiresAt;
        return send(res, 500, { error: "could not save changes, please try again" });
      }
      return send(res, 200, linkView(code, entry));
    });
    return;
  }

  /* Delete a link: removes it from the store, so its short URL stops
     redirecting and its stats disappear. Unknown codes get a 404. A
     failed persist rolls the delete back and answers 500, like the
     create handler does: without a store write the link would be
     back after a restart, so the client must not be told it is
     gone. */
  if (req.method === "DELETE" && url.pathname.startsWith("/api/links/") &&
      !url.pathname.slice("/api/links/".length).includes("/")) {
    const code = safeDecode(url.pathname.slice("/api/links/".length));
    if (code === null) return send(res, 400, { error: "invalid URL encoding in link code" });
    if (!links[code]) return send(res, 404, { error: "link not found" });
    const removed = links[code];
    delete links[code];
    if (!persist()) {
      links[code] = removed;
      return send(res, 500, { error: "could not save changes, please try again" });
    }
    return send(res, 200, { code, deleted: true });
  }

  /* QR code for a short link: an SVG generated on the fly by qr.js
     (dependency-free, byte mode, EC level L). Unknown codes 404, and
     an expired link answers 410 — a QR code for a dead link would
     only hand out a URL that redirects nowhere. */
  if (req.method === "GET" && url.pathname.startsWith("/api/links/") &&
      url.pathname.endsWith("/qr")) {
    const code = safeDecode(
      url.pathname.slice("/api/links/".length, -"/qr".length));
    if (code === null) return send(res, 400, { error: "invalid URL encoding in link code" });
    const entry = links[code];
    if (!entry || code.includes("/")) return send(res, 404, { error: "link not found" });
    if (isExpired(entry)) return send(res, 410, { error: "link has expired" });
    try {
      const { svg } = qrSvg(`${BASE}/${code}`);
      return send(res, 200, svg, "image/svg+xml");
    } catch (err) {
      return send(res, 400, { error: err.message });
    }
  }

  /* Per-link stats: code, target URL, click count, created time and the
     time of the most recent click (null if never clicked). */
  if (req.method === "GET" && url.pathname.startsWith("/api/links/")) {
    const code = safeDecode(url.pathname.slice("/api/links/".length));
    if (code === null) return send(res, 400, { error: "invalid URL encoding in link code" });
    const entry = links[code];
    if (!entry || code.includes("/")) return send(res, 404, { error: "link not found" });
    return send(res, 200, linkView(code, entry));
  }

  /* Redirect a short code: GET counts a click and redirects (302).
     HEAD answers the same status and headers without a body and without
     counting a click, so link previewers and uptime checkers can
     probe a short URL without inflating its stats — including for
     missing (404) and expired (410) codes, which previously went
     through the JSON helper and leaked a body into the HEAD reply.
     Both answers carry Cache-Control: no-store, so a browser or proxy
     never caches the 302 and silently skips the server on repeat
     visits — a cached redirect would stop clicks being counted and
     let an expired link keep working past its expiry.
     Expired links answer 410, unknown codes 404. */
  if ((req.method === "GET" || req.method === "HEAD") &&
      /^\/[A-Za-z0-9_-]{1,30}$/.test(url.pathname)) {
    const entry = links[url.pathname.slice(1)];
    if (!entry) {
      if (req.method === "HEAD") {
        res.writeHead(404, { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" });
        return res.end();
      }
      return send(res, 404, { error: "link not found" });
    }
    if (isExpired(entry)) {
      if (req.method === "HEAD") {
        res.writeHead(410, { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" });
        return res.end();
      }
      return send(res, 410, { error: "link has expired" });
    }
    if (req.method === "HEAD") {
      res.writeHead(302, { Location: entry.url, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      return res.end();
    }
    entry.clicks++;
    entry.lastClicked = new Date().toISOString();
    persist();
    res.writeHead(302, { Location: entry.url, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    return res.end();
  }

  /* A known path hit with the wrong method is a 405, not a 404: the
     route exists, so telling the client it does not sends them
     debugging the URL when the method is the actual mistake (a PUT
     to /api/shorten, a POST to /health). The Allow header names the
     methods the path does accept, as HTTP requires. Anything that
     matches no route shape at all stays a plain 404. */
  const allowed = allowedMethods(url.pathname);
  if (allowed.length > 0) {
    // A HEAD probe (e.g. HEAD /api/links) gets headers only, like
    // the HEAD redirect branch above — never a JSON body.
    if (req.method === "HEAD") {
      res.writeHead(405, {
        "Content-Type": "application/json",
        "X-Content-Type-Options": "nosniff",
        Allow: allowed.join(", "),
      });
      return res.end();
    }
    return send(res, 405,
      { error: `method ${req.method} not allowed, use ${allowed.join(" or ")}` },
      "application/json", { Allow: allowed.join(", ") });
  }

  return send(res, 404, { error: "not found" });
});

/* The methods each route shape accepts, for the 405 answer above.
   Fixed routes are matched before the generic code shapes, so
   /health reports GET only (not the GET/HEAD a short code allows)
   and /api/links/expired reports the stats GET plus the purge
   DELETE ("expired" is reserved, so it is never an updatable link). An empty list means the path is no route at all. */
function allowedMethods(pathname) {
  if (pathname === "/" || pathname === "/health") return ["GET"];
  if (pathname === "/api/shorten") return ["POST"];
  if (pathname === "/api/links") return ["GET"];
  if (pathname === "/api/links/expired") return ["GET", "DELETE"];
  if (/^\/api\/links\/[^/]+\/qr$/.test(pathname)) return ["GET"];
  if (/^\/api\/links\/[^/]+$/.test(pathname)) return ["GET", "PUT", "PATCH", "DELETE"];
  if (/^\/[A-Za-z0-9_-]{1,30}$/.test(pathname)) return ["GET", "HEAD"];
  return [];
}

if (require.main === module) {
  server.listen(PORT, () => console.log(`Shortly listening on ${BASE}`));

  /* Graceful shutdown: docker stop (and Ctrl-C) send SIGTERM/SIGINT,
     and the default is to die at once, dropping any request in flight.
     Closing the server first stops new connections and lets in-flight
     ones finish, then the process exits cleanly (code 0) — so a
     container restart never loses a redirect or a half-done create.
     Idle keep-alive connections would hold close() open, so after
     five seconds the process exits anyway. */
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

module.exports = { server, makeCode };
