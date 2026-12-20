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
