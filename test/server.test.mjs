import assert from "node:assert/strict";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { writeJson } from "../src/store.mjs";
import { healthReport, hostAllowed, sameOrigin, startServer } from "../src/server.mjs";
import { createSeats, MAX_SEAT_QUEUE } from "../src/showtimes.mjs";

const log = () => {};
const future = "2099-03-05";

function snapshot() {
  const films = [
    { key: "alpha", title: "Alpha", releaseDate: "2099-03-01", url: "https://example.invalid/alpha" },
    { key: "beta", title: "Beta", releaseDate: "2099-02-01", url: "https://example.invalid/beta" },
    { key: "old", title: "Old", releaseDate: "2000-01-01", url: "https://example.invalid/old" },
    { key: "gamma", title: "Gamma", releaseDate: "2099-04-01", tmdbId: 7, url: "https://example.invalid/gamma" },
  ];
  return {
    cinema: "ODEON Example",
    checkedAt: "2099-01-01T12:00:00.000Z",
    siteIds: ["1"],
    films,
    dates: new Map([["beta", [future, "2099-03-06"]], ["alpha", [future]]]),
    saleSince: new Map([["beta", 123]]),
    freshDates: new Map([["beta", ["2099-03-06"]]]),
    filmIds: new Map([["beta", ["b1", "b2"]], ["alpha", ["a1"]]]),
    ukDates: {},
  };
}

async function serve(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), "showtime-server-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const settingsFile = join(dir, "settings.json");
  if (options.settings) await writeJson(settingsFile, options.settings);
  let latest = { snapshot: snapshot(), lastError: null, nextCheckAt: "2099-01-01T12:05:00.000Z" };
  const server = startServer({ port: 0, settingsFile, status: () => latest, log, ...options });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const { port } = server.address();
  /** @returns {Promise<{status: number, headers: Record<string, any>, body: Buffer, json: () => any}>} */
  const request = (path, { method = "GET", headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const data = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, body: data, json: () => JSON.parse(data.toString()) });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
  return { request, port, settingsFile, setStatus: (s) => { latest = s; } };
}

const postJson = (body, headers = {}) => ({
  method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers },
});

test("Host checking allows listed names, loopback names and any port unless one is listed", () => {
  const ok = hostAllowed(["showtime.example.com", "nas.example.com:8443"]);
  assert.equal(ok("showtime.example.com"), true);
  assert.equal(ok("SHOWTIME.example.com.:443"), true);
  assert.equal(ok("nas.example.com:8443"), true);
  assert.equal(ok("nas.example.com"), false);
  assert.equal(ok("localhost:8080"), true);
  assert.equal(ok("127.0.0.1:8070"), true);
  assert.equal(ok("[::1]:8080"), true);
  assert.equal(ok("attacker.example"), false);
  assert.equal(ok("showtime.example.com.attacker.example"), false);
  assert.equal(ok(undefined), false);
  assert.equal(ok(""), false);
  assert.equal(hostAllowed(undefined)("anything.example"), true);
  assert.equal(hostAllowed([])("anything.example"), true);
});

test("an Origin must name the request's own host", () => {
  assert.equal(sameOrigin("https://showtime.example.com", "showtime.example.com"), true);
  assert.equal(sameOrigin("https://showtime.example.com", "showtime.example.com:443"), true);
  assert.equal(sameOrigin("http://127.0.0.1:8070", "127.0.0.1:8070"), true);
  assert.equal(sameOrigin("http://127.0.0.1:8071", "127.0.0.1:8070"), false);
  assert.equal(sameOrigin("https://attacker.example", "showtime.example.com"), false);
  assert.equal(sameOrigin("null", "showtime.example.com"), false);
  assert.equal(sameOrigin("file:///x", "showtime.example.com"), false);
});

test("a foreign Host is refused when ALLOWED_HOSTS is set, and unset it is only warned about", async (t) => {
  const lines = [];
  const open = await serve(t, { log: (m) => lines.push(m) });
  assert.match(lines.join("\n"), /ALLOWED_HOSTS is unset/);
  assert.equal((await open.request("/healthz", { headers: { host: "rebound.attacker.example" } })).status, 200);

  const { request, settingsFile } = await serve(t, { allowedHosts: ["showtime.example.com"] });
  const foreign = { host: "rebound.attacker.example:8070" };
  assert.equal((await request("/api/films", { headers: foreign })).status, 421);
  assert.equal((await request("/api/settings", postJson({ alertAll: false }, foreign))).status, 421);
  assert.equal((await request("/api/films", { headers: { host: "showtime.example.com" } })).status, 200);
  assert.equal((await request("/healthz", { headers: { host: "localhost:8080" } })).status, 200);
  assert.equal((await request("/healthz")).status, 200); // 127.0.0.1
  const { readJson } = await import("../src/store.mjs");
  assert.equal(await readJson(settingsFile), undefined);
});

test("writes carrying another site's Origin are refused, and JSON is still required", async (t) => {
  const { request, settingsFile } = await serve(t, { allowedHosts: ["showtime.example.com"] });
  const host = "showtime.example.com";
  const refused = await request("/api/watch", postJson({ key: "alpha", watched: true }, { host, origin: "https://attacker.example" }));
  assert.equal(refused.status, 403);
  assert.equal((await request("/api/watch", postJson({ key: "alpha", watched: true }, { host, origin: "null" }))).status, 403);
  assert.equal((await request("/api/settings", { method: "POST", body: "{}", headers: { host, "content-type": "text/plain" } })).status, 415);
  assert.equal((await request("/api/watch", postJson({ key: "alpha", watched: true }, { host, origin: `https://${host}` }))).status, 200);
  assert.equal((await request("/api/settings", postJson({ alertAll: false }, { host }))).status, 200); // no Origin: not a browser
  const { readJson } = await import("../src/store.mjs");
  assert.deepEqual((await readJson(settingsFile)).watch, ["alpha"]);
});

test("/api/films lists bookable, upcoming and followed films in release order", async (t) => {
  const { request, setStatus } = await serve(t, {
    settings: { watch: ["alpha"], alertAll: false, following: [{ tmdbId: 7, title: "Gamma" }, { tmdbId: 9, title: "Elsewhere" }] },
  });
  const res = await request("/api/films");
  assert.equal(res.status, 200);
  const body = res.json();
  assert.equal(body.cinema, "ODEON Example");
  assert.equal(body.alertAll, false);
  assert.equal(body.reReleases, "off");
  assert.deepEqual(body.films.map((f) => f.key), ["beta", "alpha", "gamma"]); // "old" opened elsewhere long ago
  const [beta, alpha, gamma] = body.films;
  assert.equal(beta.status, "bookable");
  assert.equal(beta.firstDate, future);
  assert.equal(beta.lastDate, "2099-03-06");
  assert.equal(beta.saleSince, 123);
  assert.deepEqual(beta.freshDates, ["2099-03-06"]);
  assert.equal(beta.watched, false);
  assert.equal(alpha.watched, true);
  assert.equal(gamma.status, "upcoming");
  assert.equal(gamma.watched, true); // followed by TMDB id
  assert.deepEqual(body.following.map((f) => f.tmdbId), [9]); // Gamma is already listed locally
  assert.equal(body.following[0].watched, true);

  setStatus({ snapshot: null, lastError: "HTTP 403", nextCheckAt: null });
  const failed = await request("/api/films");
  assert.equal(failed.status, 503);
  assert.match(failed.json().error, /First check failed: HTTP 403/);
  setStatus({ snapshot: null, lastError: null, nextCheckAt: null });
  assert.match((await request("/api/films")).json().error, /still running/);
});

test("/api/films and static files revalidate with ETags and compress for clients that accept it", async (t) => {
  const { request, setStatus } = await serve(t);
  const many = snapshot();
  for (let i = 0; i < 40; i++) many.films.push({ key: `film ${i}`, title: `Film ${i}`, releaseDate: "2099-05-01", url: "https://example.invalid/" });
  setStatus({ snapshot: many, lastError: null, nextCheckAt: null });
  const first = await request("/api/films");
  assert.ok(first.headers.etag);
  assert.equal(first.headers["cache-control"], "private, no-cache");
  const again = await request("/api/films", { headers: { "if-none-match": first.headers.etag } });
  assert.equal(again.status, 304);
  assert.equal(again.body.length, 0);

  const page = await request("/app.js");
  assert.equal(page.status, 200);
  assert.equal(page.headers["content-encoding"], undefined);
  const br = await request("/app.js", { headers: { "accept-encoding": "gzip, deflate, br" } });
  assert.equal(br.headers["content-encoding"], "br");
  assert.equal(br.headers.vary, "Accept-Encoding");
  assert.ok(br.body.length < page.body.length / 2);
  assert.deepEqual(brotliDecompressSync(br.body), page.body);
  const gz = await request("/app.js", { headers: { "accept-encoding": "gzip, br;q=0" } });
  assert.equal(gz.headers["content-encoding"], "gzip");
  assert.deepEqual(gunzipSync(gz.body), page.body);
  assert.equal(br.headers.etag, page.headers.etag);
  const cached = await request("/app.js", { headers: { "if-none-match": `"other", ${page.headers.etag}` } });
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.etag, page.headers.etag);

  const filmsGz = await request("/api/films", { headers: { "accept-encoding": "gzip" } });
  assert.equal(filmsGz.headers["content-encoding"], "gzip");
  assert.deepEqual(JSON.parse(gunzipSync(filmsGz.body).toString()), first.json());
});

test("every icon the page and its manifest name is served", async (t) => {
  const { request } = await serve(t);
  const page = (await request("/")).body.toString();
  const manifest = (await request("/manifest.webmanifest")).json();
  const icons = [...page.matchAll(/(?:href|src)="(\/[\w-]+\.png)"/g)].map((m) => m[1]).concat(manifest.icons.map((i) => i.src));
  assert.ok(icons.length >= 4);
  for (const icon of icons) {
    const res = await request(icon);
    assert.deepEqual([icon, res.status, res.headers["content-type"]], [icon, 200, "image/png"]);
  }
});

test("seat maps are fetched only for showtimes this server listed", async (t) => {
  const asked = [];
  const { request } = await serve(t, {
    showtimes: async () => ({ days: [{ date: future, showtimes: [{ id: "1-100" }, { id: "1-101" }] }], more: false }),
    seats: async (ids) => {
      asked.push(...ids);
      return Object.fromEntries(ids.map((id) => [id, { available: 5, total: 10, soldOut: false }]));
    },
  });
  const before = await request("/api/seats?ids=1-100");
  assert.equal(before.status, 200);
  assert.deepEqual(before.json(), { "1-100": null });
  assert.deepEqual(asked, []);
  assert.equal((await request("/api/showtimes?key=beta")).status, 200);
  const after = await request("/api/seats?ids=1-100,1-999,1-101");
  assert.deepEqual(after.json(), {
    "1-100": { available: 5, total: 10, soldOut: false },
    "1-999": null,
    "1-101": { available: 5, total: 10, soldOut: false },
  });
  assert.deepEqual(asked, ["1-100", "1-101"]);
  assert.equal((await request("/api/seats?ids=abc")).status, 400);

  const realNow = Date.now();
  t.mock.method(Date, "now", () => realNow + 31 * 60_000);
  assert.deepEqual((await request("/api/seats?ids=1-100")).json(), { "1-100": null });
  assert.equal(asked.length, 2);
});

test("a full seat queue answers 503 instead of queuing more ODEON requests", async (t) => {
  const pending = [];
  const seats = createSeats(() => ({ seatAvailability: () => new Promise((resolve) => pending.push(resolve)) }));
  const calls = [];
  for (let i = 0; calls.length < 40; i++) calls.push(seats([`1-${i}`]).catch((err) => err));
  await new Promise((r) => setImmediate(r));
  await assert.rejects(seats(["1-9999"]), { code: "BUSY" });
  const settled = await Promise.race([Promise.all(calls.slice(0, 3)), new Promise((r) => setTimeout(r, 0, "waiting"))]);
  assert.equal(settled, "waiting");
  assert.equal(pending.length, 3);
  const refused = (await Promise.all(calls.slice(3 + MAX_SEAT_QUEUE).map((c) => Promise.race([c, null])))).filter((r) => r?.code === "BUSY");
  assert.equal(refused.length, 40 - 3 - MAX_SEAT_QUEUE);
  for (const resolve of pending) resolve({ seatAvailabilities: [] });

  const { request } = await serve(t, {
    showtimes: async () => ({ days: [{ date: future, showtimes: [{ id: "1-1" }] }] }),
    seats: async () => { throw Object.assign(new Error("Too many seat requests"), { code: "BUSY" }); },
  });
  await request("/api/showtimes?key=beta");
  assert.equal((await request("/api/seats?ids=1-1")).status, 503);
});

test("health is starting until the first check, then fails once checks go stale", async (t) => {
  const staleAfterMs = 15 * 60_000;
  const t0 = 1_000_000;
  assert.deepEqual(healthReport({ startedAt: t0, lastSuccessAt: 0, staleAfterMs, now: t0 + 60_000 }), [200, { ok: true, status: "starting" }]);
  const [code, body] = healthReport({ startedAt: t0, lastSuccessAt: 0, staleAfterMs, now: t0 + 16 * 60_000 });
  assert.equal(code, 503);
  assert.match(body.reason, /no successful check in the 16 min since startup/);
  assert.equal(healthReport({ startedAt: t0, lastSuccessAt: t0 + 60_000, staleAfterMs, now: t0 + 10 * 60_000 })[0], 200);
  const [staleCode, stale] = healthReport({ startedAt: t0, lastSuccessAt: t0, staleAfterMs, now: t0 + 20 * 60_000 });
  assert.equal(staleCode, 503);
  assert.match(stale.reason, /last successful check was 20 min ago/);

  let report = [503, { ok: false, status: "stale", reason: "x" }];
  const { request } = await serve(t, { health: () => report });
  const res = await request("/healthz");
  assert.equal(res.status, 503);
  assert.equal(res.json().reason, "x");
  report = [200, { ok: true, status: "ok" }];
  assert.equal((await request("/healthz")).status, 200);
});

test("a port already in use is logged clearly instead of crashing", async (t) => {
  const { port } = await serve(t);
  const lines = [];
  const second = startServer({ port, settingsFile: "unused.json", status: () => ({}), log: (m) => lines.push(m) });
  await once(second, "error");
  assert.match(lines.at(-1), new RegExp(`port ${port} is already in use`));
});

test("/api/films marks Indian-language films, and the setting to hide them is saved", async (t) => {
  const { request, setStatus, port } = await serve(t);
  const data = snapshot();
  data.films.find((f) => f.key === "beta").language = "te";
  setStatus({ snapshot: data, lastError: null, nextCheckAt: null });
  const before = (await request("/api/films")).json();
  assert.equal(before.showIndian, true); // shown unless the owner says otherwise
  assert.deepEqual(before.films.filter((f) => f.indian).map((f) => f.key), ["beta"]);
  const save = (value) => request("/api/settings", postJson({ showIndian: value }, { host: `127.0.0.1:${port}` }));
  assert.equal((await save("no")).status, 400);
  assert.equal((await save(false)).status, 200);
  assert.equal((await request("/api/films")).json().showIndian, false);
});

test("HEAD answers like GET on every readable route, without the body", async (t) => {
  const venues = {
    several: false, imax: [], map: Buffer.from('{"v":1}'),
    logos: new Map([["a b.svg", { type: "image/svg+xml", body: Buffer.from("<svg/>") }]]),
    art: async (id) => (id === "1" ? { type: "image/jpeg", body: Buffer.from("jpeg") } : null),
    list: () => [{ id: "odeon", name: "ODEON" }], imaxCinemas: () => [], showings: async () => [],
    merge: (films) => ({ films, elsewhere: [], showings: new Map() }),
  };
  const { request } = await serve(t, {
    venues,
    showtimes: Object.assign(async () => ({ days: [{ date: future, showtimes: [{ id: "1-1" }] }], more: false }), { onDay: async () => new Map() }),
    seats: async () => ({}),
  });
  const raw = async (path, options) => {
    const { status, headers, body } = await request(path, options);
    delete headers.date;
    return { status, headers, body };
  };
  const statuses = {
    "/": 200, "/index.html": 200, "/app.js": 200, "/dates.js": 200, "/manifest.webmanifest": 200, "/healthz": 200, "/cinemas.css": 200,
    "/logos/a%20b.svg": 200, "/logos/none.svg": 404, "/logos/%ZZ": 400, "/art/1": 200, "/art/2": 404, "/map.json": 200,
    "/api/programme?cinema=odeon": 200, "/api/search?q=x": 503, "/api/horizon": 503, "/api/films": 200, "/api/seats?ids=1-1": 200,
    "/api/seats": 400, "/api/ratings?key=beta": 200, "/api/imax": 200, "/api/showtimes?key=beta": 200, "/nowhere": 404, "/api/watch": 404,
  };
  for (const [path, status] of Object.entries(statuses)) {
    for (const headers of [{}, { "accept-encoding": "br" }]) {
      const get = await raw(path, { headers });
      const head = await raw(path, { method: "HEAD", headers });
      assert.equal(get.status, status, path);
      assert.deepEqual([path, head.status, head.headers], [path, get.status, get.headers]);
      assert.equal(Number(head.headers["content-length"]), get.body.length, path);
      assert.equal(head.body.length, 0, path);
    }
  }
  const { etag } = (await request("/app.js", { method: "HEAD" })).headers;
  assert.equal((await request("/app.js", { method: "HEAD", headers: { "if-none-match": etag } })).status, 304);
});

test("HEAD on /healthz reports a failing service", async (t) => {
  const { request } = await serve(t, { health: () => [503, { ok: false }] });
  assert.equal((await request("/healthz", { method: "HEAD" })).status, 503);
});
