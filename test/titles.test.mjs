import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { filmKey } from "../src/check.mjs";
import { baseKey, baseTitle, isIndian } from "../src/titles.mjs";
import { parseTitle, Tmdb } from "../src/tmdb.mjs";
import { effectiveWatch, isWatched, watchMatcher } from "../src/watchlist.mjs";
import { harness } from "./support/harness.mjs";

test("event and format labels are removed from the base title", () => {
  const cases = {
    "Big Film - Early Access": "Big Film",
    "Big Film: Preview": "Big Film",
    "Big Film: Preview Screening": "Big Film",
    "Big Film Sing-Along": "Big Film",
    "Big Film - Fan Event": "Big Film",
    "Big Film (2D)": "Big Film",
    "Big Film 3D": "Big Film",
    "Big Film IMAX": "Big Film",
    "Big Film + Q&A": "Big Film",
    "Big Film: Fan Event (IMAX 3D)": "Big Film",
    "Big Film (Subbed)": "Big Film",
    // Kept: these name a different film or edition.
    "Big Film: Part Two": "Big Film: Part Two",
    "Big Film (1997)": "Big Film (1997)",
    "Big Film (40th Anniversary)": "Big Film (40th Anniversary)",
    "Mission: Possible – The Last One": "Mission: Possible – The Last One",
    "Preview": "Preview",
  };
  for (const [title, base] of Object.entries(cases)) assert.equal(baseTitle(title), base, title);
  assert.equal(baseKey("  Big   Film - EARLY ACCESS "), "big film");
});

test("the persisted film key is unchanged", () => {
  assert.equal(filmKey("  Big   Film - Early Access "), "big film - early access");
  assert.equal(filmKey("Big Film (2D)"), "big film (2d)");
});

test("a starred title matches its variants by base key, then by prefix and separator", () => {
  const watched = watchMatcher({ watch: ["big film"] });
  const film = (title) => ({ key: filmKey(title), title });
  assert.equal(watched(film("Big Film")), true);
  assert.equal(watched(film("Big Film - Early Access")), true);
  assert.equal(watched(film("Big Film: Preview")), true);
  assert.equal(watched(film("Big Film (2D)")), true);
  assert.equal(watched(film("Big Film - Director's Night")), true); // unknown label after a separator
  assert.equal(watched(film("Big Film: Part Two")), false); // a colon can start a sequel's title
  assert.equal(watched(film("Big Filmography")), false);
  assert.equal(watched(film("Other")), false);
  // A starred variant also matches the main listing.
  assert.equal(isWatched({ watch: ["big film - early access"] }, film("Big Film")), true);
});

test("the effective watchlist includes followed films matched through TMDB", () => {
  const films = [
    { key: "big film", title: "Big Film", tmdbId: 7 },
    { key: "other", title: "Other", tmdbId: 8 },
    { key: "unmatched", title: "Unmatched", releaseDate: "2099-01-01" },
  ];
  const settings = { watch: [], following: [{ tmdbId: 7 }, { tmdbId: 9, localKey: "unmatched", localDate: "2099-01-01" }] };
  assert.deepEqual([...effectiveWatch(settings, films)], ["big film", "unmatched"]);
  assert.deepEqual([...effectiveWatch({}, films)], []);
});

test("a starred film's early access screening alerts as a starred film", async (t) => {
  const h = await harness(t, {
    films: [{ id: "1", title: "Big Film" }, { id: "9", title: "Big Film - Early Access" }, { id: "2", title: "Other" }],
    screenings: new Map([["2", ["2099-03-01"]]]),
    settings: { watch: ["big film"], alertAll: false },
  });
  await h.run();
  h.screenings.set("9", ["2099-03-05"]);
  const { alerts } = await h.run();
  assert.deepEqual(alerts.map((a) => [a.title, a.watched]), [["Big Film - Early Access", true]]);
});

test("TMDB searches for the film behind an event title, with a fresh cache entry", async (t) => {
  assert.equal(parseTitle("Big Film - Early Access").search, "Big Film");
  assert.equal(parseTitle("Big Film: Preview Screening (2D)").search, "Big Film");
  assert.equal(parseTitle("It's A Wonderful Life (80th Anniversary)").search, "It's A Wonderful Life");
  const h = await harness(t, { films: [] });
  const tmdb = new Tmdb({ key: "test", cacheFile: join(h.dir, "tmdb.json"), log: () => {} });
  const queries = [];
  tmdb.get = async (path, q) => {
    queries.push(q.query);
    return { results: [{ id: 77, title: "Big Film", release_date: "2099-03-20", vote_count: 5 }] };
  };
  // A miss cached under the old search, and a hit for a title whose search didn't change.
  tmdb.cache = {
    "big film - early access|2099": { originalYear: null, poster: null, tmdbId: null, language: null, at: new Date().toISOString() },
    "big film|2099": { originalYear: 2099, poster: null, tmdbId: 77, language: "en", at: new Date().toISOString() },
  };
  const films = [
    { key: "big film - early access", title: "Big Film - Early Access", releaseDate: "2099-03-05" },
    { key: "big film", title: "Big Film", releaseDate: "2099-03-20" },
  ];
  await tmdb.annotate(films);
  assert.deepEqual(queries, ["Big Film"]);
  assert.deepEqual(films.map((f) => f.tmdbId), [77, 77]);
  assert.ok(tmdb.cache["big film - early access|2099|base"]);
});

test("Indian-language films are known by TMDB's language or ODEON's label, not by their subject", () => {
  for (const film of [
    { title: "King", language: "hi" }, { title: "Mysaa", language: "te" }, { title: "Unmatched (Tamil)" },
    { title: "Big Film [Hindi Dubbed]", language: "en" }, { title: "Unmatched - Malayalam" },
  ]) assert.equal(isIndian(film), true, film.title);
  for (const film of [
    { title: "Bollywoof", language: "en" }, { title: "The Bengali Detective", language: "en" },
    { title: "La Gradiva", language: "fr" }, { title: "Unmatched" }, { title: "Unmatched", language: null },
  ]) assert.equal(isIndian(film), false, film.title);
});

test("a film's language is kept, and entries cached without one are looked up again", async (t) => {
  const h = await harness(t, { films: [] });
  const tmdb = new Tmdb({ key: "test", cacheFile: join(h.dir, "tmdb.json"), log: () => {} });
  let calls = 0;
  tmdb.get = async () => (calls++, { results: [{ id: 5, title: "King", release_date: "2099-01-01", original_language: "hi" }] });
  tmdb.cache = { "king|2099": { originalYear: 2099, poster: null, tmdbId: 5, at: new Date().toISOString() } };
  const film = { key: "king", title: "King", releaseDate: "2099-01-01" };
  await tmdb.annotate([film]);
  assert.equal(film.language, "hi");
  assert.equal(film.tmdbId, 5);
  await tmdb.annotate([film]);
  assert.equal(calls, 1);
});
