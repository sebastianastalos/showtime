import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Tmdb } from "../src/tmdb.mjs";
import { startServer } from "../src/server.mjs";
import { discover, profile, monitorUK } from "../src/horizon.mjs";
import { check, writeJson, readJson } from "../src/check.mjs";

const film = { id: 123, title: "The Voyage", release_date: "1997-04-02" };
const remake = { ...film, id: 456, release_date: "2027-02-01" };
const log = () => {};
const day = 86_400_000;
const now = Date.parse("2026-12-20T12:00Z");
// Always listed, so no check sees an empty programme.
const steady = { id: "9", title: { text: "Steady" }, releaseDate: "2099-01-01" };
const uk = (...dates) => ({ results: [{ iso_3166_1: "GB", release_dates: dates.map((release_date) => ({ type: 3, release_date })) }] });

async function files(t) {
  const dir = await mkdtemp(join(tmpdir(), "showtime-discovery-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { stateFile: join(dir, "state.json"), settingsFile: join(dir, "settings.json"), cacheFile: join(dir, "cache.json") };
}

test("Upcoming takes UK cinema dates only, once each and in date order", async () => {
  const tmdb = { get: async (path, q) => {
    assert.equal(path, "discover/movie");
    assert.equal(q.region, "GB");
    assert.equal(q.with_release_type, "3|2");
    if (q.page === "2") return { results: [remake, { ...film, id: 7, release_date: "2027-01-15", original_language: "hi" }] };
    return { results: [remake, { ...film, id: 9, release_date: "2026-11-01" }, { ...remake, adult: true, id: 8 }] };
  } };
  const { films, partial } = await discover(tmdb, now);
  assert.equal(partial, false);
  assert.deepEqual(films.map((f) => [f.tmdbId, f.ukDate, f.indian]), [[7, "2027-01-15", true], [456, "2027-02-01", false]]);
  assert.equal(films[1].status, "following");
  assert.equal(films[1].originalYear, null);
  assert.equal("anniversary" in films[1], false);
});

test("explicit anniversary and year select the right original instead of a same-title remake", async () => {
  const tmdb = new Tmdb({ key: "test", log });
  tmdb.get = async () => ({ results: [remake, film] });
  assert.equal((await tmdb.lookup("The Voyage", 2027)).tmdbId, remake.id);
  assert.equal((await tmdb.lookup("The Voyage (30th Anniversary)", 2027)).tmdbId, film.id);
  assert.equal((await tmdb.lookup("The Voyage (1997)", 2027)).tmdbId, film.id);
  assert.equal((await tmdb.lookup("The Voyage (1987)", 2027)).tmdbId, null);
});

test("inferred anniversary years allow one unambiguous adjacent match but explicit years stay exact", async () => {
  const tmdb = new Tmdb({ key: "test", log });
  const results = [film, remake];
  tmdb.get = async () => ({ results });
  const title = "The Voyage (30th Anniversary)";
  const match = await tmdb.lookup(title, 2028);
  assert.equal(match.tmdbId, 123);
  assert.equal(match.originalYear, 1997);
  assert.equal((await tmdb.lookup("The Voyage (1998)", 2028)).tmdbId, null);
  results.push({ ...film, id: 789, release_date: "1999-01-01" });
  assert.equal((await tmdb.lookup(title, 2028)).tmdbId, null);
  results.push({ ...film, id: 999, vote_count: 900 });
  assert.equal((await tmdb.lookup("The Voyage", 1997)).tmdbId, 999);
  assert.equal((await tmdb.lookup("The Voyage", 1999)).tmdbId, 789);
});

test("non-Latin film titles retain distinct identities and missing alternate names are safe", async () => {
  const tmdb = new Tmdb({ key: "test", log });
  tmdb.get = async () => ({ results: [{ ...film, title: "雪" }, { ...remake, title: "月" }] });
  assert.equal((await tmdb.lookup("雪", 2027)).tmdbId, film.id);
  assert.equal((await tmdb.lookup("空", 2027)).tmdbId, null);
});

test("a TMDB outage doesn't erase a follow or announce an existing UK date on recovery", async () => {
  const state = {};
  const following = [profile(film)];
  const broken = { get: async () => { throw new Error("offline"); } };
  await assert.rejects(discover(broken, now), /unavailable/);
  await monitorUK(broken, following, state, now, log);
  assert.equal(state.uk[123].dates, undefined);
  const restored = { get: async () => uk("2027-01-15") };
  await monitorUK(restored, following, state, now + 3600_000, log);
  assert.deepEqual(state.uk[123].dates, ["2027-01-15"]);
  assert.equal(state.uk[123].pending, undefined);
  await monitorUK(broken, following, state, now + 2 * day, log);
  assert.deepEqual(state.uk[123].dates, ["2027-01-15"]);
});

test("UK tracking ignores streaming, overseas dates, old dates and initial results", async () => {
  const state = {};
  let lookups = 0;
  const tmdb = { get: async () => {
    const response = ++lookups === 1 ? uk("2026-12-25") : uk("2026-12-25", "2027-01-01");
    response.results[0].release_dates.push({ type: 4, release_date: "2027-01-03" }, { type: 2, release_date: "2010-03-01" });
    response.results.push({ iso_3166_1: "US", release_dates: [{ type: 3, release_date: "2026-12-24" }] });
    return response;
  } };
  const following = [profile(film)];
  await monitorUK(tmdb, following, state, now, log);
  assert.deepEqual(state.uk[123].dates, ["2026-12-25"]);
  assert.equal(state.uk[123].pending, undefined);
  await monitorUK(tmdb, following, state, now + 60000, log);
  assert.equal(lookups, 1);
  await monitorUK(tmdb, following, state, now + day, log);
  assert.equal(state.uk[123].pending, "2027-01-01");
  await monitorUK(tmdb, [], state, now + day, log);
  assert.deepEqual(state.uk, {});
});

test("rescheduling updates the date without sending a second announcement", async () => {
  const state = {};
  let next = "2027-01-01";
  const tmdb = { get: async () => uk(next) };
  const run = (offset, enabled = true) => monitorUK(tmdb, [profile(film)], state, now + offset * day, log, enabled);
  await run(0);
  next = "2027-01-08";
  await run(1);
  assert.deepEqual(state.uk[123].dates, [next]);
  assert.equal(state.uk[123].pending, undefined);
  state.uk[123].pending = next;
  next = "2027-01-15";
  await run(2);
  assert.equal(state.uk[123].pending, next);
  assert.equal(await run(2, false), true);
  assert.equal(state.uk[123].pending, undefined);
  await run(3);
  assert.equal(state.uk[123].pending, undefined);
});

test("search, follow, merge into local listings and unstar without disturbing existing stars", async (t) => {
  const { settingsFile } = await files(t);
  await writeJson(settingsFile, { watch: ["original"], alertAll: false });
  const snapshot = { films: [], dates: new Map(), ukDates: { 123: "2099-03-01" } };
  const tmdb = { enabled: true, get: async (path, params) => {
    if (path === "search/movie" && params.query === "Voyage") return { results: [film, remake] };
    if (path === "movie/123") return film;
    throw new Error("No such film");
  } };
  const scheduled = { title: film.title, date: "2099-03-01", year: null };
  const schedule = { current: { rows: [scheduled] } };
  const server = startServer({ port: 0, settingsFile, tmdb, schedule, status: () => ({ snapshot }), log });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/api/`;
  const get = async (path) => (await fetch(base + path)).json();
  const save = async (key, watched) => (await fetch(base + "watch", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key, watched, title: "ignored" }),
  })).status;
  const results = (await get("search?q=Voyage")).films;
  assert.deepEqual(results.map((f) => f.key), ["tmdb:123", "tmdb:456"]);
  assert.deepEqual(results[0].distribution, scheduled);
  assert.equal(results[1].distribution, undefined);
  assert.equal(await save("tmdb:99", true), 502);
  assert.equal(await save("tmdb:123", true), 200);
  assert.equal(await save("tmdb:123", true), 200);
  const { following } = await get("films");
  assert.equal(following.length, 1);
  assert.equal(following[0].title, film.title);
  assert.equal(following[0].ukDate, "2099-03-01");
  assert.deepEqual(following[0].distribution, scheduled);
  snapshot.films = [{ key: "the voyage (imax)", releaseDate: "2099-03-01", tmdbId: film.id }];
  const matched = await get("films");
  assert.equal(matched.films[0].watched, true);
  assert.equal(matched.following.length, 0);
  assert.equal(await save("the voyage (imax)", false), 200);
  assert.deepEqual(await readJson(settingsFile), { watch: ["original"], alertAll: false, showEvents: false, showIndian: true, ukAlerts: true, following: [] });
  const preference = async (ukAlerts) => (await fetch(base + "settings", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ukAlerts }),
  })).status;
  assert.equal(await preference("false"), 400);
  assert.equal(await preference(false), 200);
  assert.equal((await get("films")).ukAlerts, false);
});

test("local stars survive renamed editions but stay separate from a same-title remake", async (t) => {
  const { settingsFile } = await files(t);
  const local = { key: "the voyage", title: film.title, tmdbId: film.id, releaseDate: "2099-03-01" };
  const snapshot = { films: [local], dates: new Map() };
  const server = startServer({ port: 0, settingsFile, status: () => ({ snapshot }), log });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/api/`;
  const get = async () => (await fetch(base + "films")).json();
  const save = async (key, watched) => {
    const r = await fetch(base + "watch", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, watched }) });
    assert.equal(r.status, 200);
    await r.json();
  };
  await save(local.key, true);
  assert.equal((await readJson(settingsFile)).following[0].tmdbId, film.id);
  snapshot.films = [{ ...local, tmdbId: null }];
  assert.equal((await get()).films[0].watched, true);
  const edition = { ...local, key: "the voyage (30th anniversary)", title: "The Voyage (30th Anniversary)" };
  snapshot.films = [edition, { ...local, tmdbId: remake.id }];
  const guide = await get();
  assert.equal(guide.following.length, 0);
  assert.equal(guide.films.find((f) => f.tmdbId === film.id).watched, true);
  assert.equal(guide.films.find((f) => f.tmdbId === remake.id).watched, false);
  await save(edition.key, false);
  assert.deepEqual((await readJson(settingsFile)).following, []);
  snapshot.films = [local];
  assert.equal((await get()).films[0].watched, false);
});

test("a film no cinema lists yet has its review scores, on a card and on its page", async (t) => {
  const { settingsFile } = await files(t);
  const row = { title: "The Voyage", year: 1997, date: "2099-03-01", returning: true };
  const schedule = { current: { rows: [row] }, async read() { return this.current; } };
  const tmdb = { enabled: true, get: async (path) => ({ results: path === "search/movie" ? [film] : [] }) };
  const asked = [];
  const ratings = {
    enabled: true, load: async () => {}, refresh: async () => {}, fill: async () => {}, brief: (id) => (id === film.id ? { tomatoes: 80 } : undefined),
    held: (id) => (id === "77" ? {} : null), forFilm: async (id) => { asked.push(id); return [{ id: "imdb", value: 7.8 }]; },
  };
  const snapshot = { cinema: "ODEON Example", films: [], dates: new Map() };
  const server = startServer({ port: 0, settingsFile, status: () => ({ snapshot }), log, tmdb, schedule, ratings });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const get = async (path) => (await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`)).json();
  const [back] = (await get("horizon")).returns;
  assert.deepEqual([back.key, back.scores], ["tmdb:123", { tomatoes: 80 }]);
  assert.equal((await get("ratings?key=tmdb:123")).ratings.length, 1);
  assert.equal((await get("ratings?key=tmdb:77")).ratings.length, 1, "its scores were read before a restart");
  assert.deepEqual((await get("ratings?key=tmdb:999")).ratings, [], "a film the page was never shown isn't looked up");
  assert.deepEqual(asked, [123, 77]);
});

test("discovery sources degrade independently and cannot set ODEON availability", async (t) => {
  const { settingsFile } = await files(t);
  const title = "The Voyage";
  const row = { title, year: 1997, date: "2099-03-01", returning: true };
  const snapshot = { cinema: "ODEON Example", films: [{ title, originalYear: 1997, key: "the voyage", releaseDate: row.date }], dates: new Map() };
  const schedule = { current: { rows: [row] }, async read() { return this.current; } };
  const tmdb = { enabled: true, get: async () => { throw new Error("offline"); } };
  const server = startServer({ port: 0, settingsFile, status: () => ({ snapshot }), log, tmdb, schedule });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const get = async (path) => (await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`)).json();
  const guide = await get("films");
  assert.equal(guide.scheduleStatus, "current");
  assert.equal(guide.films[0].status, "upcoming");
  assert.equal(guide.films[0].distribution.date, row.date);
  assert.equal("cinemas" in guide, false); // ODEON alone
  assert.equal("history" in guide, false);
  const withoutTMDB = await get("horizon");
  assert.equal(withoutTMDB.partial, true);
  const [back] = withoutTMDB.returns; // TMDB can't say which film it is, so it can't be starred
  assert.deepEqual({ ...back, key: null }, { key: null, title, synopsis: "", url: null, originalYear: 1997, status: "following", reRelease: true, distribution: row, unidentified: true });
  schedule.current = { rows: [row], stale: true };
  assert.equal((await get("films")).scheduleStatus, "stale");
  schedule.current = { rows: [], unavailable: true };
  assert.equal((await get("films")).scheduleStatus, "unavailable");
  let failOnce = true;
  tmdb.get = async () => {
    if (failOnce) {
      failOnce = false;
      throw new Error("one TMDB query failed");
    }
    return { results: [] };
  };
  assert.equal((await get("horizon")).partial, true);
  const withoutFDA = await get("horizon");
  assert.equal(withoutFDA.scheduleUnavailable, true);
  assert.equal(withoutFDA.partial, false);
  tmdb.enabled = false;
  const localOnly = await get("films");
  assert.equal(localOnly.discovery, false);
  assert.equal(localOnly.films.length, guide.films.length);
});

for (const kind of ["local star", "TMDB follow"]) {
  test(`${kind} recovers a pulled run with the same poll cache and sends only once`, async (t) => {
    const { stateFile, settingsFile, cacheFile } = await files(t);
    const local = kind === "local star";
    const key = "the voyage";
    await writeJson(settingsFile, {
      alertAll: false, ukAlerts: false, watch: local ? [key] : [], following: local ? [] : [profile(film)],
    });
    await writeJson(stateFile, { uk: { 123: { dates: [], checkedAt: 0 } }, cinemas: { "1": {
      datesTracked: true, films: { [key]: { dates: { "2099-12-20": 1 } } },
    } } });
    let dates = [];
    let catalogues = 0;
    const cache = { odeon: {
      sites: async () => [{ id: "1", name: { text: "Home" } }],
      get: async () => {
        catalogues++;
        return { films: [{ id: "2", title: { text: film.title }, releaseDate: film.release_date }, steady] };
      },
      screeningDates: async () => new Map([["9", ["2099-12-31"]], ...(dates.length ? [["2", dates]] : [])]),
    } };
    const tmdb = new Tmdb({ key: "mock", cacheFile, log });
    tmdb.get = async (path) => path === "search/movie" ? { results: [film] } : uk("2099-06-01");
    const posts = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
      if (options?.method !== "POST") return new Response(null, { status: 404 });
      posts.push(JSON.parse(options.body));
      return new Response(null);
    });
    const run = () => check({ cinemas: ["1"], stateFile, settingsFile, cache, tmdb, log,
      webhook: "https://discord.invalid", showtimes: async () => ({ days: [] }) });
    const baseline = await run();
    if (!local) assert.equal(baseline.snapshot.ukDates[123], "2099-06-01");
    assert.equal(posts.length, 0);
    dates = ["2099-09-01"];
    await run();
    await run();
    assert.equal(catalogues, 1);
    assert.equal(posts.length, local ? 1 : 0);
    cache.catalogueAt = 0;
    await run();
    assert.equal(catalogues, 2);
    assert.equal(posts.length, 1);
    // Starred before its pulled run: it returns. Followed but unmatched until now: it's new to you.
    assert.match(posts[0].content, local ? /⭐.*is back/ : /⭐.*now bookable/);
    dates.push("2099-09-02");
    await run();
    assert.equal(posts.length, 1);
  });
}

test("a pending UK notification retries, then local tickets trigger one separate starred alert", async (t) => {
  const { settingsFile, stateFile, cacheFile } = await files(t);
  await writeJson(settingsFile, { following: [profile(film)], alertAll: false });
  await writeJson(stateFile, { cinemas: { "1": { films: {}, datesTracked: true } }, uk: { 123: { dates: [], checkedAt: 0 } } });
  const tmdb = new Tmdb({ key: "test", cacheFile, log });
  tmdb.get = async (path) => path === "search/movie" ? { results: [film] } : uk("2099-04-01");
  let active = false;
  const odeon = {
    sites: async () => [{ id: "1", name: { text: "Home" } }],
    get: async () => ({ films: [{ id: "2", title: { text: "The Voyage (1997)" }, releaseDate: "2099-04-01" }, steady] }),
    screeningDates: async () => new Map([["9", ["2099-12-31"]], ...(active ? [["2", ["2099-04-01"]]] : [])]),
  };
  const posts = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options?.method !== "POST") return new Response(null, { status: 404 });
    posts.push(JSON.parse(options.body));
    return new Response(null, { status: posts.length === 1 ? 503 : 200 });
  });
  const run = () => check({ cinemas: ["1"], settingsFile, stateFile, tmdb, cache: { odeon },
    showtimes: async () => ({ days: [] }), webhook: "https://discord.invalid", log });
  await run();
  await run();
  await run();
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1], posts[0]);
  assert.match(posts[0].content, /UK cinema date/);
  active = true;
  await run();
  await run();
  assert.equal(posts.length, 3);
  assert.match(posts[2].content, /⭐.*bookable/);

  // A new date during the same run shouldn't ping again. A separate run, after
  // a week with no dates listed, should.
  odeon.screeningDates = async () => new Map([["2", ["2099-04-01", "2099-04-02"]]]);
  await run();
  assert.equal(posts.length, 3);
  const state = await readJson(stateFile);
  Object.assign(state.cinemas["1"].films["the voyage (1997)"], { dates: { "1997-04-02": 1 }, unlistedAt: Date.now() - 8 * day });
  await writeJson(stateFile, state);
  const annotate = tmdb.annotate;
  tmdb.annotate = async () => ({ failed: "offline" });
  await run();
  assert.equal(posts.length, 3);
  tmdb.annotate = annotate;
  await run();
  await run();
  assert.equal(posts.length, 4);
  assert.match(posts[3].content, /⭐.*bookable/);
});
