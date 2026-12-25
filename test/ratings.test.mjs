import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Ratings, parseRatings, ratingsTtl } from "../src/ratings.mjs";

const HOUR = 3600_000;
const reply = (id, ratings, keywords = []) => ({ id: 9, ids: { tmdb: id, imdb: `tt${id}` }, ratings, keywords });
const scores = (critics, letterboxd) => [{ source: "tomatoes", value: critics, votes: 50 }, { source: "letterboxd", value: letterboxd, votes: 900 }];

async function setup(t, answer) {
  const dir = await mkdtemp(join(tmpdir(), "showtime-ratings-"));
  const cacheFile = join(dir, "ratings.json");
  const clock = { at: Date.parse("2026-12-22T12:00:00Z") };
  const asked = [];
  const lines = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { ids } = JSON.parse(init.body);
    asked.push(ids);
    return answer(ids);
  });
  const make = () => new Ratings({ key: "secret-key", cacheFile, log: (m) => lines.push(m), now: () => clock.at });
  const ratings = make();
  t.after(async () => { await ratings.saving; await rm(dir, { recursive: true, force: true }); });
  return { ratings, make, clock, asked, lines, cacheFile };
}

test("scores are read on the scale the page shows", () => {
  const item = reply(5, [
    ...scores(77, 8.4), { source: "popcorn", value: 90, votes: 10 }, { source: "tomatoesaudience", value: 1, votes: 10 },
    { source: "imdb", value: 8.5, votes: 3 }, { source: "metacritic", value: 70 },
  ], [{ name: "certified-fresh" }]);
  const out = Object.fromEntries(parseRatings(item, 5).map((r) => [r.id, r]));
  assert.deepEqual(Object.keys(out).sort(), ["imdb", "letterboxd", "popcorn", "tomatoes"]);
  assert.deepEqual([out.tomatoes.value, out.tomatoes.certified, out.letterboxd.value, out.popcorn.value], [77, true, 4.2, 90]);
  assert.equal(out.imdb.url, "https://www.imdb.com/title/tt5/");
  // Each links to the film's own page there, and only ever to that site.
  const pages = (rt, lb) => parseRatings(reply(5, [{ source: "tomatoes", value: 70, url: rt }, { source: "popcorn", value: 70, url: rt }, { source: "letterboxd", value: 7, url: lb }]), 5).map((r) => r.url);
  assert.deepEqual(pages("/m/one_2027", "/film/one-2027/"), ["https://www.rottentomatoes.com/m/one_2027", "https://www.rottentomatoes.com/m/one_2027", "https://letterboxd.com/film/one-2027/"]);
  assert.deepEqual(pages(".evil.example/m/x", "javascript:alert(1)"), [null, null, "https://letterboxd.com/tmdb/5/"]);
  // 0% from real reviews counts; an empty 0 doesn't. A rotten film is never certified.
  assert.deepEqual(parseRatings(reply(1, [{ source: "tomatoes", value: 0, votes: 12 }]), 1).map((r) => r.value), [0]);
  assert.deepEqual(parseRatings(reply(1, [{ source: "tomatoes", value: 0, votes: 0 }, { source: "letterboxd", value: 0, votes: 4 }, { source: "imdb", value: null }]), 1), []);
  assert.equal(parseRatings(reply(1, scores(40, 5), ["certified-fresh"]), 1)[0].certified, undefined);
});

test("one request covers every film that's due, and lists read only the cache", async (t) => {
  const { ratings, make, clock, asked, cacheFile } = await setup(t, (ids) => Response.json(ids.filter((id) => id !== 3).map((id) => reply(id, scores(66, 7.8)))));
  const films = [
    { tmdbId: 1, firstDate: "2026-12-20" }, { tmdbId: 2, releaseDate: "2026-12-21", reRelease: true }, { tmdbId: 3, releaseDate: "2027-06-01" }, { tmdbId: null },
  ];
  assert.equal(ratings.brief(1), undefined);
  await ratings.refresh(films);
  assert.deepEqual(asked, [[1, 2, 3]]);
  assert.deepEqual(ratings.brief(1), { tomatoes: 66, letterboxd: 3.9 });
  assert.equal(ratings.brief(3), undefined);
  await ratings.refresh(films);
  assert.equal(asked.length, 1);
  assert.deepEqual((await ratings.forFilm(2, films[1])).map((r) => r.id), ["tomatoes", "letterboxd"]);
  assert.equal(asked.length, 1, "a film's page uses the same cache");
  clock.at += 25 * HOUR; // the new release and the unknown film are due, the re-release isn't
  await ratings.refresh(films);
  assert.deepEqual(asked[1], [1, 3]);
  await ratings.saving;
  assert.ok(!(await readFile(cacheFile, "utf8")).includes("secret-key"));
  const restarted = make();
  await restarted.load();
  assert.deepEqual(restarted.brief(2), { tomatoes: 66, letterboxd: 3.9 });
});

test("films nothing is known of are read at once, together, and only those", async (t) => {
  const { ratings, asked, clock } = await setup(t, (ids) => Response.json(ids.map((id) => reply(id, scores(66, 7.8)))));
  await ratings.refresh([{ tmdbId: 1, firstDate: "2026-12-20" }]);
  await Promise.all([ratings.fill([{ tmdbId: 1 }, { tmdbId: 2 }, { tmdbId: null }]), ratings.fill([{ tmdbId: 2 }, { tmdbId: 3 }])]);
  assert.deepEqual(asked, [[1], [2], [3]], "though the lists' next batch isn't for ten minutes");
  assert.deepEqual(ratings.brief(3), { tomatoes: 66, letterboxd: 3.9 });
  clock.at += 25 * HOUR;
  await ratings.fill([{ tmdbId: 1, firstDate: "2026-12-20" }]);
  assert.equal(asked.length, 3, "one that's merely due waits for a batch");
});

test("a slow or refused read of new films doesn't hold the page up", async (t) => {
  let answer = () => new Promise(() => {});
  const { ratings, asked } = await setup(t, () => answer());
  await ratings.fill([{ tmdbId: 1 }], 20);
  assert.equal(ratings.brief(1), undefined);
  ratings.batch = null;
  answer = () => new Response("", { status: 429 });
  await ratings.fill([{ tmdbId: 1 }]);
  await ratings.fill([{ tmdbId: 1 }]);
  assert.equal(asked.length, 2, "a refusal is respected");
});

test("scores saved before their links were kept still show, and are read again", async (t) => {
  const { ratings, asked, clock, cacheFile } = await setup(t, (ids) => Response.json(ids.map((id) => reply(id, scores(66, 7.8)))));
  await writeFile(cacheFile, JSON.stringify({ 1: { v: 2, at: clock.at, ratings: [{ id: "tomatoes", value: 50, votes: 5, url: null }] }, 2: { v: 1, at: clock.at, ratings: [] } }));
  await ratings.load();
  assert.deepEqual([ratings.brief(1), ratings.held(2)], [{ tomatoes: 50 }, null]);
  await ratings.refresh([{ tmdbId: 1, reRelease: true }]);
  await ratings.refresh([{ tmdbId: 1, reRelease: true }]);
  assert.deepEqual([asked, ratings.brief(1).tomatoes], [[[1]], 66]);
});

test("a used-up limit keeps the scores there are, stops asking, and drops them after a week", async (t) => {
  let limited = false;
  const { ratings, clock, asked, lines } = await setup(t, (ids) =>
    limited ? new Response("", { status: 429, headers: { "Retry-After": "7200" } }) : Response.json(ids.map((id) => reply(id, scores(90, 8)))));
  const film = { tmdbId: 1, firstDate: "2026-12-20" };
  await ratings.refresh([film]);
  limited = true;
  clock.at += 25 * HOUR;
  await ratings.refresh([film]);
  assert.equal(asked.length, 2);
  clock.at += HOUR;
  await ratings.refresh([film]);
  assert.equal((await ratings.forFilm(1, film)).length, 2);
  await assert.rejects(ratings.forFilm(2), /isn't being asked/);
  assert.equal(asked.length, 2, "nothing is asked until the limit resets");
  assert.ok(lines.every((l) => !l.includes("secret-key")));
  clock.at += 7 * 24 * HOUR;
  assert.equal(ratings.brief(1), undefined);
});

test("scores saved by an older version are read again", async (t) => {
  const { ratings, asked, cacheFile, clock } = await setup(t, (ids) => Response.json(ids.map((id) => reply(id, scores(90, 8)))));
  await writeFile(cacheFile, JSON.stringify({ 1: { at: clock.at, ratings: [{ id: "letterboxd", value: 3.2 }] } }));
  await ratings.refresh([{ tmdbId: 1 }]);
  assert.deepEqual(asked, [[1]]);
  assert.equal(ratings.brief(1).letterboxd, 4);
});

test("new releases are checked daily, old films weekly", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  const days = (film) => ratingsTtl(film, now) / (24 * HOUR);
  assert.deepEqual([{ firstDate: "2026-12-26" }, { releaseDate: "2027-03-01" }, { reRelease: true, firstDate: "2026-12-22" }, {}].map(days), [1, 3, 7, 3]);
});
