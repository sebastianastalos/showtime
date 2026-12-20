import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { Tmdb } from "../src/tmdb.mjs";
import { harness } from "./support/harness.mjs";

const NOW = Date.parse("2027-03-01T12:00:00Z");
const MIN = 60_000;

test("a film id not seen before refreshes the catalogue within minutes, once", async (t) => {
  const h = await harness(t, { now: NOW, films: [{ id: "0", title: "Other" }], screenings: new Map([["0", ["2027-03-02"]]]) });
  const run = () => h.run({ catalogueEveryMs: 30 * MIN });
  const catalogues = () => h.requests.filter((r) => r === "films").length;
  await run();
  assert.equal(catalogues(), 1);
  // Three minutes later a new film goes on sale; the catalogue is refetched at once.
  h.advance(3 * MIN);
  h.films.push({ id: "5", title: "New Film" });
  h.screenings.set("5", ["2027-03-03"]);
  assert.deepEqual((await run()).alerts.map((a) => a.title), ["New Film"]);
  assert.equal(catalogues(), 2);
  // An id the catalogue doesn't have: one quick retry after two minutes, then the slower one.
  h.screenings.set("6", ["2027-03-03"]);
  h.advance(MIN);
  await run();
  assert.equal(catalogues(), 2);
  h.advance(2 * MIN);
  await run();
  assert.equal(catalogues(), 3);
  h.advance(5 * MIN);
  await run();
  assert.equal(catalogues(), 3);
  h.advance(6 * MIN);
  await run();
  assert.equal(catalogues(), 4);
});

test("TMDB looks up films that just went on sale first, and the rest after the alerts", async (t) => {
  const events = [];
  const h = await harness(t, {
    webhookStatus: () => events.push("post") && 200,
    now: NOW,
    films: [{ id: "0", title: "Other" }, { id: "1", title: "New Film" }, { id: "2", title: "Coming Soon", releaseDate: "2027-06-01" }],
    screenings: new Map([["0", ["2027-03-02"]]]),
  });
  await h.run();
  events.length = 0;
  const tmdb = new Tmdb({ key: "test", cacheFile: join(h.dir, "tmdb.json"), log: () => {} });
  tmdb.get = async (path, q) => {
    events.push(`tmdb:${q.query}`);
    return { results: [] };
  };
  h.screenings.set("1", ["2027-03-03"]);
  await h.run({ tmdb });
  assert.deepEqual(events, ["tmdb:New Film", "tmdb:Other", "post", "tmdb:Coming Soon"]);
});
