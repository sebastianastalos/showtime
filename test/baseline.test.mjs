import assert from "node:assert/strict";
import test from "node:test";
import { writeJson } from "../src/check.mjs";
import { harness } from "./support/harness.mjs";

const films = Array.from({ length: 25 }, (_, i) => ({ id: String(i), title: `Film ${i}` }));
const all = () => new Map(films.map((f) => [f.id, ["2099-03-01", "2099-03-02"]]));

test("an empty first listing is a failed check, not a baseline", async (t) => {
  const h = await harness(t, { films });
  await assert.rejects(h.run(), /listed no films/);
  assert.equal(await h.state(), undefined);
  h.screenings = all();
  const { alerts } = await h.run();
  assert.deepEqual(alerts, []);
  assert.equal(h.posts.length, 1); // just the welcome
  assert.match(h.posts[0].content, /now watching/);
});

test("an empty listing when date tracking starts is a failed check too", async (t) => {
  const h = await harness(t, { films, screenings: all() });
  // Seen before dates were tracked: every film, with no dates.
  const seen = Object.fromEntries(films.map((f) => [f.title.toLowerCase(), { title: f.title, firstSeen: "2099-01-01" }]));
  await writeJson(h.stateFile, { cinemas: { 1: { name: "ODEON Example", films: seen } } });
  h.screenings = new Map();
  await assert.rejects(h.run(), /listed no films/);
  h.screenings = all();
  await h.run();
  assert.deepEqual(h.posts, []);
});

test("a baseline isn't taken while the catalogue lacks most listed films", async (t) => {
  const h = await harness(t, { films: films.slice(0, 5), screenings: all() });
  await assert.rejects(h.run(), /catalogue doesn't know 20 of 25 listed films/);
  h.films = films;
  await h.run();
  assert.deepEqual(h.posts.map((p) => p.content.slice(0, 30)), ["👀 Showtime is now watching **"]);
});

test("an empty listing later on fails without forgetting what was listed", async (t) => {
  const h = await harness(t, { films, screenings: all() });
  await h.run();
  const before = await h.state();
  h.screenings = new Map();
  await assert.rejects(h.run(), /listed no films/);
  assert.deepEqual(await h.state(), before);
  h.screenings = all();
  assert.deepEqual((await h.run()).alerts, []);
});
