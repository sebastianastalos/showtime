import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Tmdb } from "../src/tmdb.mjs";

async function tmdbWith(t, results) {
  const dir = await mkdtemp(join(tmpdir(), "showtime-tmdb-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const tmdb = new Tmdb({ key: "test", cacheFile: join(dir, "cache.json"), log: () => {} });
  tmdb.get = async () => ({ results });
  return tmdb;
}

test("a festival premiere two years before the UK release isn't a re-release", async (t) => {
  const tmdb = await tmdbWith(t, [{ id: 1, title: "Quiet Field", release_date: "2022-02-11", vote_count: 300 }]);
  const films = [{ key: "quiet field", title: "Quiet Field", releaseDate: "2024-05-12" }];
  await tmdb.annotate(films);
  assert.equal(films[0].reRelease, false);
  assert.equal(films[0].originalYear, null);
  assert.equal(films[0].tmdbId, 1); // still the same film, for scores and following
});

test("a film from three or more years before is a re-release, including from an older cache", async (t) => {
  const tmdb = await tmdbWith(t, [{ id: 2, title: "Old Classic", release_date: "2021-02-11", vote_count: 300 }]);
  const films = [
    { key: "old classic", title: "Old Classic", releaseDate: "2024-05-12" },
    { key: "cached", title: "Cached", releaseDate: "2024-05-12" },
  ];
  // Cached under the old two-year rule: re-evaluated, not trusted.
  tmdb.cache = { "cached|2024": { originalYear: 2022, poster: null, tmdbId: 3, at: new Date().toISOString() } };
  await tmdb.annotate(films);
  assert.deepEqual(films.map((f) => [f.reRelease, f.originalYear]), [[true, 2021], [false, null]]);
});

test("another cinema's old film isn't mistaken for an unknown new one with its name", async (t) => {
  const tmdb = await tmdbWith(t, [
    { id: 1, title: "Maze", release_date: "1986-06-01", vote_count: 3000, popularity: 8 },
    { id: 2, title: "Maze", release_date: "2027-01-01", vote_count: 0, popularity: 0.3 },
  ]);
  const films = [
    { key: "maze", title: "Maze", releaseDate: "2027-01-09", elsewhere: true },
    { key: "maze", title: "Maze", releaseDate: "2027-01-09" }, // ODEON's own listing is a new release
  ];
  await tmdb.annotate(films);
  assert.deepEqual(films.map((f) => [f.tmdbId, f.originalYear]), [[1, 1986], [2, null]]);
  // A new film people have heard of stays the new one.
  tmdb.get = async () => ({ results: [
    { id: 3, title: "Coast", release_date: "1990-06-01", vote_count: 3000 }, { id: 4, title: "Coast", release_date: "2027-01-01", vote_count: 2, popularity: 12 },
  ] });
  const [coast] = [{ key: "coast", title: "Coast", releaseDate: "2027-01-09", elsewhere: true }];
  await tmdb.annotate([coast]);
  assert.equal(coast.tmdbId, 4);
});

test("the running time and certificate say which old film another cinema means", async (t) => {
  const tmdb = await tmdbWith(t, []);
  const details = { 1: [137, "12A"], 2: [135, "U"], 3: [9, null], 4: [90, "U"] };
  let asked = 0;
  tmdb.get = async (path) => {
    if (path === "search/movie") return { results: [
      { id: 1, title: "King Bran", release_date: "1989-06-01", vote_count: 436 }, { id: 2, title: "King Bran", release_date: "1944-06-01", vote_count: 142 },
      { id: 4, title: "King Bran", release_date: "1979-06-01", vote_count: 120 }, { id: 3, title: "King Bran", release_date: "2026-11-09", vote_count: 0, popularity: 0.2 },
    ] };
    asked++;
    const [runtime, certification] = details[path.split("/")[1]];
    return { runtime, release_dates: { results: [{ iso_3166_1: "GB", release_dates: [{ certification }] }] } };
  };
  const listed = (runtime, certificate) => ({ key: `king bran ${runtime} ${certificate}`, title: "King Bran", releaseDate: "2027-01-20", elsewhere: true, runtime, certificate });
  const films = [listed(137, "U"), listed(137, null), listed(10, "U"), listed(null, "U")];
  await tmdb.annotate(films);
  assert.deepEqual(films.map((f) => f.tmdbId), [2, 1, 3, 3]);
  // An answer kept from before this was checked is looked up again, once.
  asked = 0;
  for (const hit of Object.values(tmdb.cache)) delete hit.v;
  await tmdb.annotate([listed(137, "U")]);
  await tmdb.annotate([listed(137, "U")]);
  assert.equal(asked, 4);
});

test("another cinema's way of writing a title is tried when the usual search finds nothing", async (t) => {
  const tmdb = await tmdbWith(t, []);
  const asked = [];
  const library = [{ id: 1, title: "Sun & Moon", release_date: "1973-01-01", vote_count: 70 }, { id: 2, title: "The Storm", release_date: "1971-01-01", vote_count: 500 }, { id: 3, title: "Arlo", release_date: "2010-01-01", vote_count: 3000 }, { id: 4, title: "Year One: The Start", release_date: "2026-12-25" }];
  tmdb.get = async (path, { query }) => {
    asked.push(query);
    // TMDB also finds a film by the other titles it has.
    return { results: library.filter((f) => f.title === query || (query === "The Secret World of Arlo" && f.id === 3) || (query === "Year One" && f.id === 4)) };
  };
  const films = ["Sun & Moon", "Jo Director's The Storm", "The Secret World of Arlo", "Year One"].map((title) => ({ key: title.toLowerCase(), title, releaseDate: "2027-01-09", elsewhere: true }));
  await tmdb.annotate(films);
  assert.deepEqual(films.map((f) => f.tmdbId), [1, 2, 3, 4]);
  assert.deepEqual(asked, ["Sun", "Sun & Moon", "Jo Director's The Storm", "The Storm", "The Secret World of Arlo", "Year One"]);
});

test("an anniversary listing finds the film TMDB knows without its subtitle", async (t) => {
  const tmdb = await tmdbWith(t, []);
  const library = [
    { id: 1, title: "Moon Saga", release_date: "1977-05-25", vote_count: 20000 },
    { id: 2, title: "Moon Saga", release_date: "1977-01-01", vote_count: 3 },
  ];
  tmdb.get = async (path, { query }) => ({ results: library.filter((r) => r.title === query) });
  const film = (title) => ({ key: title.toLowerCase(), title, releaseDate: "2027-02-19" });
  const films = [film("Moon Saga: The First One (50th Anniversary)"), film("Moon Saga: The First One (40th Anniversary)"), film("Moon Saga: Another")];
  await tmdb.annotate(films);
  assert.deepEqual(films.map((f) => f.tmdbId), [1, null, null]);
});
