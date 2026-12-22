import assert from "node:assert/strict";
import test from "node:test";
import { createPopularity } from "../src/popularity.mjs";

const HOUR = 3600_000;
function setup(answer) {
  const asked = [];
  const lines = [];
  const clock = { at: 1000 * HOUR };
  const tmdb = { get: async (path) => { asked.push(path); return answer(Number(path.split("/")[1])); } };
  return { asked, lines, clock, popularity: createPopularity(tmdb, { log: (m) => lines.push(m), now: () => clock.at }) };
}

test("each film's score is read once a day, whatever the number of listings", async () => {
  const { asked, clock, popularity } = setup((id) => ({ popularity: id * 10, backdrop_path: id === 1 ? "/wide.jpg" : null }));
  await popularity.refresh([1, 2, 2, null, undefined]);
  assert.deepEqual(asked.sort(), ["movie/1", "movie/2"]);
  assert.deepEqual([popularity.get(1), popularity.get(2), popularity.get(3), popularity.get(null)], [10, 20, null, null]);
  assert.deepEqual([popularity.backdrop(1), popularity.backdrop(2), popularity.backdrop(3)], ["/wide.jpg", null, null]);
  clock.at += 23 * HOUR;
  await popularity.refresh([1, 2]);
  assert.equal(asked.length, 2);
  clock.at += 2 * HOUR;
  await popularity.refresh([2]);
  assert.equal(asked.length, 3);
  assert.equal(popularity.get(1), null, "a film no longer listed is forgotten");
});

test("an outage keeps yesterday's scores, stops early and tries again in an hour", async () => {
  let down = false;
  const { asked, lines, clock, popularity } = setup((id) => { if (down) throw new Error("TMDB is down"); return { popularity: id, backdrop_path: "/b.jpg" }; });
  const ids = Array.from({ length: 40 }, (_, i) => i + 1);
  await popularity.refresh(ids);
  down = true;
  clock.at += 25 * HOUR;
  asked.length = 0;
  await popularity.refresh(ids);
  assert.ok(asked.length < 10, `${asked.length} requests during an outage`);
  assert.deepEqual(lines, ["popularity: TMDB is down"]);
  assert.deepEqual([popularity.get(1), popularity.backdrop(1)], [1, "/b.jpg"]);
  down = false;
  clock.at += HOUR;
  asked.length = 0;
  await popularity.refresh(ids);
  assert.equal(asked.length, 40);
});
