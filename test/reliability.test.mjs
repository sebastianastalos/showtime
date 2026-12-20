import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { check, readJson, writeJson } from "../src/check.mjs";
import { weekStart } from "../src/releases.mjs";
import { startServer } from "../src/server.mjs";
import { createSeats } from "../src/showtimes.mjs";
import { Tmdb } from "../src/tmdb.mjs";
import { withAvailability } from "../src/ui/booking.js";

const date = "2099-02-01";
const log = () => {};

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "showtime-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// Each run gets a cold cache and reads the previous run's state from disk.
async function fixture(t, titles, { failAt, firstRun, settings } = {}) {
  const dir = await tempDir(t);
  const stateFile = join(dir, "state.json");
  const settingsFile = join(dir, "settings.json");
  const releaseLog = join(dir, "releases.jsonl");
  if (!firstRun) await writeJson(stateFile, { cinemas: { "1": { films: {}, datesTracked: true } } });
  if (settings) await writeJson(settingsFile, settings);
  const films = titles.map((text, i) => ({ id: String(i), title: { text }, releaseDate: date }));
  const odeon = {
    sites: async () => [{ id: "1", name: { text: "Local" } }],
    get: async () => ({ films }),
    screeningDates: async () => new Map(films.map((f) => [f.id, [date]])),
  };
  const posts = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options?.method !== "POST") return new Response(null, { status: 404 });
    posts.push(JSON.parse(options.body));
    return new Response(null, { status: posts.length === failAt ? 503 : 200 });
  });
  const run = (options = {}) => check({
    cinemas: ["1"], stateFile, settingsFile, releaseLog, log,
    cache: { odeon }, webhook: "https://discord.invalid",
    showtimes: async () => ({ days: [] }),
    ...options,
  });
  return { dir, posts, run, releaseLog, odeon, stateFile, state: () => readJson(stateFile) };
}

test("Discord retries only the failed batch, even when starred films were sent out of order", async (t) => {
  const { run, posts, state, releaseLog } = await fixture(t, ["Alpha", "Beta"], {
    failAt: 2, settings: { watch: ["beta"] },
  });
  await assert.rejects(run(), /HTTP 503/);
  assert.deepEqual((await state()).pendingAlerts.map((a) => a.key), ["alpha"]);
  await run();
  await run();
  assert.deepEqual(posts.map((p) => p.embeds[0].title), ["Beta", "Alpha", "Alpha"]);
  assert.deepEqual((await state()).pendingAlerts, []);
  assert.equal((await readFile(releaseLog, "utf8")).trim().split("\n").length, 2);
});

test("new sale markers exclude the baseline and stay put when more dates are added", async (t) => {
  const { run, odeon } = await fixture(t, ["Alpha", "Beta"], { firstRun: true });
  odeon.screeningDates = async () => new Map([["0", [date]]]);
  assert.equal((await run()).snapshot.saleSince.get("alpha"), 0);
  odeon.screeningDates = async () => new Map([["0", [date]], ["1", [date]]]);
  const since = (await run()).snapshot.saleSince.get("beta");
  assert.ok(since > 0);
  odeon.screeningDates = async () => new Map([["0", [date, "2099-02-02"]], ["1", [date, "2099-02-03"]]]);
  const { snapshot } = await run();
  assert.equal(snapshot.saleSince.get("alpha"), 0);
  assert.equal(snapshot.saleSince.get("beta"), since);
});

test("Slack resumes at the first unconfirmed batch after a restart", async (t) => {
  const titles = Array.from({ length: 21 }, (_, i) => `Film ${i}`);
  const { run, posts } = await fixture(t, titles, { failAt: 2 });
  const options = { webhook: "https://hooks.slack.com.invalid/test" };
  await assert.rejects(run(options), /HTTP 503/);
  await run(options);
  await run(options);
  const alerts = posts.filter((p) => p.blocks);
  assert.deepEqual(alerts.map((p) => p.blocks.length), [20, 1, 1]);
  assert.match(alerts[2].text, /Film 20/);
});

test("a failed weekly announcement retries without any new dates, then stays sent", async (t) => {
  const { run, posts, state } = await fixture(t, ["Alpha", "Beta", "Gamma", "Delta"], {
    failAt: 2, settings: { alertAll: false, watch: ["beta"] },
  });
  await run();
  const weeks = (await state()).cinemas["1"].weeks;
  assert.deepEqual(weeks.announced, []);
  assert.deepEqual(weeks.ready, [weekStart(date)]);
  await run();
  await run();
  assert.equal(posts.length, 3);
  assert.match(posts[1].content, /Times for/);
  assert.match(posts[1].embeds[0].description, /Beta/);
  assert.deepEqual(posts[2], posts[1]);
  assert.deepEqual((await state()).cinemas["1"].weeks.announced, [weekStart(date)]);
});

test("first-run confirmation can retry without turning the baseline into new films", async (t) => {
  const { run, posts } = await fixture(t, ["Alpha", "Beta"], {
    failAt: 1, firstRun: true, settings: { watch: ["beta"] },
  });
  await assert.rejects(run(), /HTTP 503/);
  await run();
  await run();
  assert.equal(posts.length, 3);
  assert.match(posts[0].content, /now watching/);
  assert.deepEqual(posts[1], posts[0]);
  assert.equal(posts[2].embeds[0].title, "Beta");
});

test("expired alerts and weeks are pruned without sending old messages", async (t) => {
  const { run, posts, state, stateFile } = await fixture(t, []);
  const saved = await state();
  saved.pendingAlerts = [{ siteIds: ["1"], dates: ["2000-01-01"] }];
  saved.cinemas["1"].weeks = { announced: [], pending: {}, ready: ["1999-12-31"] };
  await writeJson(stateFile, saved);
  await run();
  assert.deepEqual(posts, []);
  assert.deepEqual((await state()).pendingAlerts, []);
  assert.deepEqual((await state()).cinemas["1"].weeks.ready, []);
});

test("console-only checks acknowledge alerts without printing them again", async (t) => {
  const { run, posts, state } = await fixture(t, ["Alpha"]);
  const output = t.mock.method(console, "log", () => {});
  await run({ webhook: "" });
  await run({ webhook: "" });
  assert.equal(output.mock.callCount(), 1);
  assert.match(output.mock.calls[0].arguments[0], /Alpha/);
  assert.deepEqual(posts, []);
  assert.deepEqual((await state()).pendingAlerts, []);
});

test("dry runs preview TMDB results without sending alerts or changing files", async (t) => {
  const { dir, run, posts, state, odeon } = await fixture(t, ["Alpha"]);
  const cache = { odeon };
  const before = await state();
  const cacheFile = join(dir, "tmdb.json");
  const tmdb = new Tmdb({ key: "mock", cacheFile, log });
  tmdb.lookup = async () => ({ originalYear: 1997, tmdbId: 42 });
  const { snapshot } = await run({ tmdb, cache, dryRun: true });
  assert.equal(snapshot.films[0].originalYear, 1997);
  assert.deepEqual(posts, []);
  assert.deepEqual(await state(), before);
  assert.deepEqual(await readdir(dir), ["state.json"]);
  await run({ tmdb, cache });
  assert.equal((await readJson(cacheFile))["alpha|2099"].tmdbId, 42);
  assert.equal(posts.length, 1);
});

test("a state read error cannot silently start a new tracking history", async (t) => {
  const { dir, posts, run } = await fixture(t, ["Alpha"]);
  const stateFile = join(dir, "unreadable");
  await mkdir(stateFile);
  await assert.rejects(run({ stateFile }), { code: "EISDIR" });
  assert.deepEqual(posts, []);
});

test("an inaccessible optional metadata cache doesn't block ticket alerts", async (t) => {
  const { dir, posts, run } = await fixture(t, ["Alpha"]);
  const tmdb = new Tmdb({ key: "mock", cacheFile: dir, log });
  const { snapshot } = await run({ tmdb });
  assert.ok(snapshot.tmdbError);
  assert.equal(posts[0].embeds[0].title, "Alpha");
});

test("a failed settings write rejects only its request and later writes still merge", async (t) => {
  const dir = await tempDir(t);
  const settingsFile = join(dir, "settings.json");
  const server = startServer({ port: 0, settingsFile, log });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => {
    const res = await fetch(base + path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    await res.json();
    return res.status;
  };
  await mkdir(settingsFile + ".tmp");
  assert.equal(await post("/api/watch", { key: "alpha", watched: true }), 500);
  await rmdir(settingsFile + ".tmp");
  assert.deepEqual(await Promise.all([
    post("/api/settings", { alertAll: false }),
    post("/api/watch", { key: "beta", watched: true }),
  ]), [200, 200]);
  assert.deepEqual(await readJson(settingsFile), { watch: ["beta"], alertAll: false, showEvents: false, ukAlerts: true });
  const module = await fetch(base + "/booking.js");
  assert.equal(module.status, 200);
  assert.match(module.headers.get("content-type"), /javascript/);
  await module.text();
});

test("an empty seat count disables a screening until a later check finds seats", async () => {
  const showing = { soldOut: false, bookUrl: "https://example.invalid/picker" };
  const seats = createSeats(() => ({
    seatAvailability: async () => ({
      isSoldOut: false, seatAvailabilities: [{ status: "Sold" }, { status: "Broken" }],
    }),
  }));
  const full = withAvailability(showing, (await seats(["1-1"]))["1-1"]);
  assert.equal(full.soldOut, true);
  assert.equal(full.bookUrl, null);
  assert.equal(full.seat.pct, 100);
  const reopened = withAvailability(showing, { available: 1, total: 4 });
  assert.equal(reopened.soldOut, false);
  assert.equal(reopened.bookUrl, showing.bookUrl);
  assert.equal(reopened.seat.pct, 75);
});

test("an unavailable seat map differs from an explicit sold-out response", async () => {
  const showing = { soldOut: false, bookUrl: "https://example.invalid/picker" };
  const seats = createSeats(() => ({ seatAvailability: async (id) => ({ isSoldOut: id === "full" }) }));
  const maps = await seats(["unknown", "full"]);
  assert.equal(withAvailability(showing, null).bookUrl, showing.bookUrl);
  assert.equal(withAvailability(showing, maps.unknown).bookUrl, showing.bookUrl);
  assert.equal(withAvailability(showing, maps.full).bookUrl, null);
  assert.equal(withAvailability({ ...showing, soldOut: true }, { available: 3, total: 4 }).bookUrl, null);
});
