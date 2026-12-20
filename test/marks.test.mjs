import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEFAULT_SETTINGS } from "../src/check.mjs";
import { startServer } from "../src/server.mjs";
import { readJson, writeJson } from "../src/store.mjs";
import { markMatcher, withMark } from "../src/watchlist.mjs";

const AT = "2099-01-01T12:00:00.000Z";

test("a mark covers the film's own listing, its variants and its TMDB follow", () => {
  const markOf = markMatcher({ marks: { "big film": { state: "booked", at: AT }, "tmdb:7": { state: "booked", at: "2099-01-02T00:00:00.000Z" } } });
  assert.deepEqual(markOf({ key: "big film" }), { key: "big film", state: "booked", at: AT });
  assert.equal(markOf({ key: "big film - early access", title: "Big Film - Early Access" })?.key, "big film");
  assert.equal(markOf({ key: "big film (imax)", title: "Big Film (IMAX)" })?.key, "big film");
  assert.equal(markOf({ key: "big film 2", title: "Big Film 2" }), null);
  assert.equal(markOf({ key: "anniversary edition", title: "Anniversary Edition", tmdbId: 7 })?.key, "tmdb:7");
  assert.equal(markOf({ key: "other" }), null);
});

test("settings without marks, or with malformed ones, mark nothing", () => {
  for (const settings of [{}, { watch: ["a"] }, { marks: null }, { marks: [] }, { marks: { a: { state: "loved" } } }, { marks: { a: { state: "seen" } } }, undefined]) {
    assert.equal(markMatcher(settings)({ key: "a" }), null, JSON.stringify(settings));
  }
});

test("a new mark replaces any mark on the same film, and null clears it", () => {
  let marks = withMark(undefined, "big film", "booked", AT);
  assert.deepEqual(marks, { "big film": { state: "booked", at: AT } });
  const later = "2099-01-03T00:00:00.000Z";
  marks = withMark({ ...marks, other: { state: "booked", at: AT } }, "big film - early access", "booked", later);
  assert.deepEqual(marks, { other: { state: "booked", at: AT }, "big film - early access": { state: "booked", at: later } });
  assert.deepEqual(withMark(marks, "big film", null, AT), { other: { state: "booked", at: AT } });
});

async function serve(t, settings) {
  const dir = await mkdtemp(join(tmpdir(), "showtime-marks-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const settingsFile = join(dir, "settings.json");
  if (settings) await writeJson(settingsFile, settings);
  const snapshot = {
    cinema: "ODEON Example", checkedAt: AT, siteIds: ["1"], ukDates: {},
    films: [
      { key: "alpha", title: "Alpha", releaseDate: "2099-03-01", url: "https://example.invalid/alpha" },
      { key: "ended", title: "Ended", releaseDate: "2000-01-01", url: "https://example.invalid/ended" },
    ],
    dates: new Map([["alpha", ["2099-03-05"]]]),
    lastShown: new Map([["alpha", "2099-03-05"], ["ended", "2000-02-01"]]),
  };
  const server = startServer({ port: 0, settingsFile, status: () => ({ snapshot }), log: () => {}, allowedHosts: ["showtime.example.com"] });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;
  const post = (body, headers = {}) =>
    fetch(`${url}/api/mark`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const films = async () => (await fetch(`${url}/api/films`)).json();
  return { settingsFile, post, films };
}

test("settings saved before marks existed load, and /api/films reports no marks", async (t) => {
  const old = { watch: ["alpha", "ended"], alertAll: true, showEvents: false, ukAlerts: true };
  const { films } = await serve(t, old);
  const body = await films();
  assert.deepEqual(body.marks, {});
  assert.deepEqual(body.films.map((f) => [f.key, f.watched, f.mark]), [["ended", true, null], ["alpha", true, null]]);
  assert.equal(body.alertAll, true);
  assert.deepEqual({ ...DEFAULT_SETTINGS, ...old }.watch, ["alpha", "ended"]);
});

test("/api/mark validates, saves and clears marks, and /api/films returns them", async (t) => {
  const { settingsFile, post, films } = await serve(t, { watch: ["alpha", "ended"] });
  for (const body of [{ key: "alpha", state: "seen" }, { key: "alpha", state: "loved" }, { key: "", state: "booked" }, { key: "alpha" }, { key: "x".repeat(201), state: "booked" }, null]) {
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await post({ key: "alpha", state: "booked" }, { origin: "https://attacker.example" })).status, 403);
  assert.equal((await post({ key: "alpha", state: "booked" }, { "content-type": "text/plain" })).status, 415);
  assert.equal(await readJson(settingsFile).then((s) => s.marks), undefined);

  assert.equal((await post({ key: "alpha", state: "booked" })).status, 200);
  let body = await films();
  const alpha = body.films.find((f) => f.key === "alpha");
  assert.equal(alpha.mark.state, "booked");
  assert.ok(Date.parse(alpha.mark.at));
  assert.equal(alpha.lastShown, null); // still listed
  assert.equal(body.films.find((f) => f.key === "ended").lastShown, "2000-02-01");
  assert.equal(body.marks.alpha.state, "booked");

  assert.equal((await post({ key: "alpha", state: null })).status, 200);
  body = await films();
  assert.deepEqual(body.marks, {});
  assert.deepEqual((await readJson(settingsFile)).watch, ["alpha", "ended"]); // the star stays
});

test("a check remembers each film's last listed date once its run ends", async (t) => {
  const { harness, DAY, iso } = await import("./support/harness.mjs");
  const NOW = Date.parse("2027-03-01T12:00:00Z");
  const h = await harness(t, { now: NOW, films: [{ id: "0", title: "Other" }, { id: "1", title: "Alpha" }, { id: "2", title: "Beta" }],
    screenings: new Map([["0", [iso(NOW + 9 * DAY)]], ["1", [iso(NOW), iso(NOW + DAY)]], ["2", [iso(NOW)]]]) });
  await h.run();
  // Beta was recorded by an older version: no lastDate, only when it stopped being listed.
  const state = await h.state();
  state.cinemas[1].films.beta = { title: "Beta", firstSeen: iso(NOW - 30 * DAY), dates: {}, listedAt: NOW - 20 * DAY, unlistedAt: NOW - 10 * DAY };
  await writeJson(h.stateFile, state);
  h.screenings.delete("2");
  h.advance(3 * DAY);
  h.screenings.delete("1");
  const { snapshot } = await h.run();
  assert.equal(snapshot.lastShown.get("alpha"), iso(NOW + DAY));
  assert.equal(snapshot.lastShown.get("beta"), iso(NOW - 11 * DAY));
});
