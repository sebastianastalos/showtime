import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { shouldAlert, writeJson } from "../src/check.mjs";
import { Tmdb } from "../src/tmdb.mjs";
import { DAY, harness, iso } from "./support/harness.mjs";

const NOW = Date.parse("2027-03-01T12:00:00Z");
const D = (n) => iso(NOW + n * DAY); // n days after the start

test("shouldAlert decides each alert from the film's situation", () => {
  const cases = [
    // [situation, expected]
    [{ isNew: true, alertAll: true }, "new"],
    [{ isNew: true, alertAll: false }, null],
    [{ isNew: true, alertAll: false, watched: true }, "new"],
    [{ isNew: true, alertAll: true, event: true }, null],
    [{ isNew: true, alertAll: true, event: true, watched: true }, "new"],
    [{ isNew: true, alertAll: true, hidden: true }, null], // a kind of film the settings hide
    [{ isNew: true, alertAll: true, hidden: true, watched: true }, "new"],
    [{ isNew: true, alertAll: true, firstRun: true }, null], // the baseline
    [{ isNew: true, firstRun: true, watched: true }, "new"], // a starred film already on sale
    [{ newRun: true, alertAll: true }, "back"],
    [{ newRun: true, alertAll: false }, null],
    [{ newRun: true, watched: true }, "back"],
    [{ newRun: true, alertAll: true, event: true }, null],
    [{ generalOpened: true, watched: true }, "general"],
    [{ generalOpened: true, alertAll: true }, null], // only starred films hear about general booking
    [{ matched: true }, "new"],
    [{ alertAll: true, watched: true }, null], // still listed, nothing changed
  ];
  for (const [situation, expected] of cases) assert.equal(shouldAlert(situation), expected, JSON.stringify(situation));
});

test("with no saved settings only starred films alert, and the welcome says so", async (t) => {
  const h = await harness(t, { now: NOW, settings: null, films: [{ id: "0", title: "Other" }, { id: "1", title: "Home Alone" }, { id: "2", title: "Jaws" }], screenings: new Map([["0", [D(0)]]]) });
  await h.run();
  assert.match(h.posts[0].content, /when a film you've starred becomes bookable/);
  h.clear();
  await h.settings({ watch: ["jaws"] }); // saved by an older version, without alertAll
  h.screenings.set("1", [D(1)]);
  h.screenings.set("2", [D(1)]);
  assert.deepEqual((await h.run()).alerts.map((a) => a.title), ["Jaws"]);
  // A saved choice is kept.
  await h.settings({ watch: [], alertAll: true });
  h.films.push({ id: "3", title: "Alien" });
  h.screenings.set("3", [D(2)]);
  assert.deepEqual((await h.run()).alerts.map((a) => a.title), ["Alien"]);
});

async function established(t, options = {}) {
  const h = await harness(t, { now: NOW, films: [{ id: "0", title: "Other" }, { id: "1", title: "Home Alone" }], screenings: new Map([["0", [D(0), D(30)]]]), ...options });
  await h.run();
  h.clear();
  return h;
}

test("with alert-all on, a title shown before alerts again when it comes back", async (t) => {
  const h = await established(t);
  h.screenings.set("1", [D(1)]);
  assert.deepEqual((await h.run()).alerts.map((a) => [a.title, a.kind]), [["Home Alone", "new"]]);
  // Its run ends; a week later it returns.
  h.advance(2 * DAY);
  h.screenings.delete("1");
  await h.run();
  h.advance(8 * DAY);
  h.screenings.set("1", [D(20)]);
  const back = await h.run();
  assert.deepEqual(back.alerts.map((a) => [a.title, a.kind]), [["Home Alone", "back"]]);
  assert.match(h.posts.at(-1).content, /🎟️ \*\*Home Alone\*\* is back/);
  assert.match(h.posts.at(-1).embeds[0].description, /Back for a new run/);
  // More dates in the same run don't alert again.
  h.screenings.set("1", [D(20), D(21)]);
  assert.deepEqual((await h.run()).alerts, []);
});

test("a short gap or replaced dates aren't a new run", async (t) => {
  const h = await established(t, { settings: { watch: ["home alone"] } });
  h.screenings.set("1", [D(2)]);
  await h.run();
  // Dates cancelled and replaced within the run (previously a duplicate alert).
  h.screenings.set("1", [D(10)]);
  assert.deepEqual((await h.run()).alerts, []);
  // Off for three days, then back.
  h.screenings.delete("1");
  await h.run();
  h.advance(3 * DAY);
  h.screenings.set("1", [D(12)]);
  assert.deepEqual((await h.run()).alerts, []);
  assert.deepEqual(h.titles(), ["Home Alone"]);
});

test("a starred film's preview and its general booking each alert once", async (t) => {
  const h = await established(t, { settings: { watch: ["home alone"], alertAll: false } });
  h.screenings.set("1", [D(5)]); // one preview
  assert.deepEqual((await h.run()).alerts.map((a) => a.kind), ["new"]);
  h.screenings.set("1", [D(5), D(12)]); // a second preview date
  assert.deepEqual((await h.run()).alerts, []);
  h.screenings.set("1", [D(5), D(12), D(13), D(14), D(15)]);
  const general = await h.run();
  assert.deepEqual(general.alerts.map((a) => a.kind), ["general"]);
  assert.match(h.posts.at(-1).content, /⭐ \*\*Home Alone\*\* is open for general booking/);
  h.screenings.set("1", [D(5), D(12), D(13), D(14), D(15), D(16), D(17)]);
  assert.deepEqual((await h.run()).alerts, []);
});

test("a film first listed for general booking doesn't get a second alert", async (t) => {
  const h = await established(t, { settings: { watch: ["home alone"], alertAll: false } });
  h.screenings.set("1", [D(5), D(6), D(7)]);
  assert.deepEqual((await h.run()).alerts.map((a) => a.kind), ["new"]);
  h.screenings.set("1", [D(5), D(6), D(7), D(8), D(9)]);
  assert.deepEqual((await h.run()).alerts, []);
});

test("two dates on or after the release date, or at the baseline, aren't a preview", async (t) => {
  const h = await established(t, { settings: { watch: ["home alone", "other"], alertAll: false } });
  h.films[1].releaseDate = D(5);
  h.screenings.set("1", [D(5), D(6)]); // the last two days of a short run, not a preview
  assert.deepEqual((await h.run()).alerts.map((a) => a.kind), ["new"]);
  h.screenings.set("1", [D(5), D(6), D(7)]);
  h.screenings.set("0", [D(0), D(30), D(31)]); // Other had two dates at the baseline
  assert.deepEqual((await h.run()).alerts, []);
});

test("an old state file loads and keeps its stars, seen films and pending alerts", async (t) => {
  const h = await harness(t, {
    now: NOW,
    films: [{ id: "1", title: "Alpha" }, { id: "2", title: "Beta" }, { id: "3", title: "Gamma" }, { id: "4", title: "Delta" }],
    screenings: new Map([["1", [D(1)]], ["3", [D(2)]], ["4", [D(3)]]]),
    settings: { watch: ["alpha"], alertAll: true, showEvents: false, ukAlerts: true },
  });
  // As written by 0.11.0: no run fields, a pending alert, a seen film no longer listed.
  await writeJson(h.stateFile, {
    cinemas: { 1: {
      name: "ODEON Example", datesTracked: true,
      films: {
        alpha: { title: "Alpha", firstSeen: D(-20), dates: { [D(1)]: NOW - 20 * DAY } },
        beta: { title: "Beta", firstSeen: D(-40), dates: {} },
        gamma: { title: "Gamma", firstSeen: D(-1), dates: { [D(2)]: NOW - DAY } },
        delta: { title: "Delta", firstSeen: D(-30), dates: {} },
      },
      weeks: { announced: [], pending: {}, ready: [] },
    } },
    pendingAlerts: [{ key: "gamma", siteIds: ["1"], cinema: "ODEON Example", title: "Gamma", watched: false, url: "https://example.invalid/gamma", dates: [D(2)], releaseDate: D(2), runtime: 100, filmIds: ["3"], posters: [] }],
  });
  const { alerts } = await h.run();
  // Gamma was pending; Delta's dates are all new, so it's back (the rule before runs were tracked).
  assert.deepEqual(alerts.map((a) => [a.title, a.kind ?? "new"]), [["Gamma", "new"], ["Delta", "back"]]);
  const state = await h.state();
  assert.deepEqual(state.pendingAlerts, []);
  assert.equal(state.cinemas[1].films.alpha.firstSeen, D(-20));
  assert.equal(state.cinemas[1].films.alpha.listedAt, NOW);
  // Beta isn't listed and has no run history: it keeps the old rule until it's listed again.
  assert.equal(state.cinemas[1].films.beta.unlistedAt, undefined);
  h.advance(DAY);
  h.screenings.delete("1");
  await h.run();
  assert.equal((await h.state()).cinemas[1].films.alpha.unlistedAt, NOW + DAY);
});

test("a film matched on TMDB to something not followed doesn't alert when followed weeks later", async (t) => {
  const h = await established(t, { settings: { alertAll: false, following: [{ tmdbId: 1, title: "Something else" }] } });
  const tmdb = new Tmdb({ key: "test", cacheFile: join(h.dir, "tmdb.json"), log: () => {} });
  let up = false;
  tmdb.get = async (path, q) => {
    if (!up) throw new Error("TMDB 503");
    return { results: [{ id: 55, title: q.query, release_date: "2099-01-01", vote_count: 9 }] };
  };
  h.screenings.set("1", [D(1), D(2)]);
  await h.run({ tmdb }); // bookable while TMDB is down: awaiting a match
  assert.equal((await h.state()).cinemas[1].films["home alone"].awaitingMatch, true);
  up = true;
  await h.run({ tmdb }); // matched to film 55, which isn't followed
  assert.equal((await h.state()).cinemas[1].films["home alone"].awaitingMatch, undefined);
  h.advance(14 * DAY);
  h.screenings.set("1", [D(15), D(16)]);
  await h.settings({ alertAll: false, following: [{ tmdbId: 1, title: "Something else" }, { tmdbId: 55, title: "Home Alone" }] });
  assert.deepEqual((await h.run({ tmdb })).alerts, []);
  assert.deepEqual(h.posts, []);
});

test("a retitled listing keeps its record instead of alerting again", async (t) => {
  const h = await established(t);
  h.screenings.set("1", [D(3)]);
  await h.run();
  h.films[1].title = "Home Alone (2D)"; // same ODEON id
  h.screenings.set("1", [D(3), D(4)]);
  assert.deepEqual((await h.run()).alerts, []);
  const films = (await h.state()).cinemas[1].films;
  assert.equal(films["home alone (2d)"].title, "Home Alone (2D)");
  assert.equal(films["home alone (2d)"].firstSeen, films["home alone"].firstSeen);
  // A new id under a new title is still a new film.
  h.films.push({ id: "7", title: "Home Alone 2" });
  h.screenings.set("7", [D(5)]);
  assert.deepEqual((await h.run()).alerts.map((a) => a.title), ["Home Alone 2"]);
  assert.deepEqual(h.titles(), ["Home Alone", "Home Alone 2"]);
});
