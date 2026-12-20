// Review scores for the details sheet: IMDb, Rotten Tomatoes (critics and audience) and
// Letterboxd, all via MDBList (https://mdblist.com) by TMDB id. Looked up only when a
// film's sheet opens, and cached on disk (MDBList allows up to 7 days for personal use).

import { readJson, writeJson } from "./store.mjs";

const API = "https://api.mdblist.com/";
const FOUND_TTL_MS = 3 * 864e5;
const EMPTY_TTL_MS = 864e5; // films not out yet gain scores later

// MDBList source -> what the page shows. Values are kept on the provider's own scale.
const SOURCES = {
  imdb: { id: "imdb", max: 10 },
  tomatoes: { id: "tomatoes", max: 100 },
  popcorn: { id: "popcorn", max: 100 },
  tomatoesaudience: { id: "popcorn", max: 100 },
  letterboxd: { id: "letterboxd", max: 5 },
};

export class Ratings {
  constructor({ key, cacheFile, log = console.log }) {
    this.key = key?.trim();
    this.cacheFile = cacheFile;
    this.log = log;
    this.cache = null;
    this.inflight = new Map();
    this.saving = Promise.resolve(); // writes go one at a time: they share a .tmp file
  }

  save() {
    this.saving = this.saving
      .then(() => writeJson(this.cacheFile, this.cache))
      .catch((err) => this.log(`ratings: couldn't save the cache: ${err.message}`));
    return this.saving;
  }

  get enabled() {
    return Boolean(this.key);
  }

  async fetch(tmdbId) {
    const url = new URL(`tmdb/movie/${encodeURIComponent(tmdbId)}/`, API);
    url.searchParams.set("apikey", this.key);
    const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (res.status === 404) return [];
    if (res.status === 401 || res.status === 403) throw new Error(`MDBList rejected the key (${res.status})`);
    if (res.status === 429) throw new Error("MDBList's daily limit is used up");
    if (!res.ok) throw new Error(`MDBList -> HTTP ${res.status}`);
    const data = /** @type {any} */ (await res.json());
    const imdbId = data.imdbid ?? data.imdb_id ?? data.ids?.imdb ?? null;
    const out = [];
    for (const r of Array.isArray(data.ratings) ? data.ratings : []) {
      const src = SOURCES[r?.source];
      const value = Number(r?.value);
      if (!src || r.value == null || !Number.isFinite(value) || value <= 0 || value > src.max) continue;
      if (out.some((o) => o.id === src.id)) continue;
      out.push({
        id: src.id,
        value,
        votes: Number(r.votes) || null,
        url: src.id === "imdb" && imdbId ? `https://www.imdb.com/title/${imdbId}/` : src.id === "letterboxd" ? `https://letterboxd.com/tmdb/${tmdbId}/` : null,
      });
    }
    return out;
  }

  /** @returns {Promise<{id:string,value:number,votes:number|null,url:string|null}[]>} */
  async forFilm(tmdbId) {
    if (!this.enabled || !tmdbId) return [];
    this.cache ??= await readJson(this.cacheFile, {});
    const hit = this.cache[tmdbId];
    const ttl = hit?.ratings.length ? FOUND_TTL_MS : EMPTY_TTL_MS;
    if (hit && Date.now() - hit.at < ttl) return hit.ratings;
    if (this.inflight.has(tmdbId)) return this.inflight.get(tmdbId);
    const job = this.fetch(tmdbId)
      .then(
        (ratings) => {
          this.cache[tmdbId] = { ratings, at: Date.now() };
          this.save();
          return ratings;
        },
        (err) => {
          this.log(`ratings: ${err.message}`);
          if (hit) return hit.ratings; // stale beats nothing
          throw err;
        },
      )
      .finally(() => this.inflight.delete(tmdbId));
    this.inflight.set(tmdbId, job);
    return job;
  }
}
