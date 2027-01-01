// Review scores: IMDb, Rotten Tomatoes (critics and audience) and Letterboxd, all via MDBList
// (https://mdblist.com) by TMDB id. One request covers up to 200 films, so the lists show the
// critics' and Letterboxd scores and a film's page shows all four from the same cache.
//
// MDBList asks for data to be fetched when it's needed rather than on a timer, and kept no
// longer than 7 days. So opening the page is what refreshes the films that are due.

import { readJson, writeJson } from "./store.mjs";

const API = "https://api.mdblist.com/tmdb/movie/";
const DAY = 864e5;
const KEEP_MS = 7 * DAY;
const BATCH = 200;
const BATCH_GAP_MS = 10 * 60_000;
const RETRY_MS = 3600_000;
const FORMAT = 3; // entries saved in another shape are shown until they're read again
const READABLE = new Set([2, FORMAT]); // 2 had no Rotten Tomatoes links

// MDBList source -> what the page shows. MDBList gives Letterboxd out of 10; the page uses its own 5.
const SOURCES = {
  imdb: { id: "imdb", max: 10 },
  tomatoes: { id: "tomatoes", max: 100, zero: true },
  popcorn: { id: "popcorn", max: 100, zero: true },
  tomatoesaudience: { id: "popcorn", max: 100, zero: true },
  letterboxd: { id: "letterboxd", max: 10, scale: 0.5 },
};

/** The film's own page at the source. MDBList gives a path; anything but a plain one is ignored. */
function pageOf(source, path, { tmdbId, imdbId }) {
  if (source === "imdb") return imdbId ? `https://www.imdb.com/title/${imdbId}/` : null;
  if (source === "letterboxd") return /^\/film\/[\w-]+\/$/.test(path ?? "") ? `https://letterboxd.com${path}` : `https://letterboxd.com/tmdb/${tmdbId}/`;
  return /^\/m\/[\w-]+$/.test(path ?? "") ? `https://www.rottentomatoes.com${path}` : null; // critics and audience share a page
}

/** One film from an MDBList reply, as [{id, value, votes, url, certified?}]. */
export function parseRatings(item, tmdbId) {
  const imdbId = item.ids?.imdb ?? item.imdbid ?? item.imdb_id ?? null;
  const certified = (item.keywords ?? []).some((k) => (k?.name ?? k) === "certified-fresh");
  const out = [];
  for (const r of Array.isArray(item.ratings) ? item.ratings : []) {
    const src = SOURCES[r?.source];
    const value = Number(r?.value);
    if (!src || r.value == null || !Number.isFinite(value) || value < 0 || value > src.max) continue;
    if (value === 0 && !(src.zero && r.votes > 0)) continue; // 0% happens; a bare 0 means no score yet
    if (out.some((o) => o.id === src.id)) continue;
    out.push({
      id: src.id,
      value: value * (src.scale ?? 1),
      votes: Number(r.votes) || null,
      url: pageOf(src.id, r.url, { tmdbId, imdbId }),
      ...(src.id === "tomatoes" && certified && value >= 60 && { certified: true }),
    });
  }
  return out;
}

/** How long a film's scores stay current: a new release's move daily, an old film's hardly ever. */
export function ratingsTtl(film, now = Date.now()) {
  const opens = Date.parse(film?.firstDate ?? film?.releaseDate ?? film?.ukDate ?? "");
  if (film?.reRelease) return KEEP_MS;
  return opens > now - 30 * DAY && opens < now + 14 * DAY ? DAY : 3 * DAY;
}

export class Ratings {
  constructor({ key, cacheFile, log = console.log, now = Date.now }) {
    this.key = key?.trim();
    this.cacheFile = cacheFile;
    this.log = log;
    this.now = now;
    this.cache = null;
    this.loading = null;
    this.wanted = new Map(); // TMDB id -> film, waiting for the next batch
    this.batch = null;
    this.nextBatch = 0;
    this.pausedUntil = 0; // after a refusal, nothing is asked until then
    this.inflight = new Map();
    this.saving = Promise.resolve(); // writes go one at a time, so the newest lands last
  }

  get enabled() {
    return Boolean(this.key);
  }

  load() {
    return (this.loading ??= readJson(this.cacheFile, {}).then((saved) => {
      this.cache = Object.fromEntries(Object.entries(saved).filter(([, e]) => READABLE.has(e?.v) && this.now() - e.at < KEEP_MS));
    }));
  }

  save() {
    this.saving = this.saving
      .then(() => {
        for (const [id, e] of Object.entries(this.cache)) if (this.now() - e.at >= KEEP_MS) delete this.cache[id];
        return writeJson(this.cacheFile, this.cache);
      })
      .catch((err) => this.log(`ratings: couldn't save the cache: ${err.message}`));
    return this.saving;
  }

  /** What's known, unless it's older than MDBList allows. */
  held(tmdbId) {
    const hit = this.cache?.[tmdbId];
    return hit && this.now() - hit.at < KEEP_MS ? hit : null;
  }

  due(tmdbId, film) {
    const hit = this.held(tmdbId);
    return !hit || hit.v !== FORMAT || this.now() - hit.at >= (hit.ratings.length ? ratingsTtl(film, this.now()) : Math.min(DAY, ratingsTtl(film, this.now())));
  }

  async fetch(ids) {
    if (this.now() < this.pausedUntil) throw new Error("MDBList isn't being asked for now");
    const url = new URL(API);
    url.searchParams.set("apikey", this.key);
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ ids: ids.map(Number), append_to_response: ["keyword"] }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      this.pausedUntil = this.now() + 60_000;
      throw new Error(`MDBList: ${err.message}`);
    }
    if (!res.ok) {
      const wait = Number(res.headers.get("retry-after")) * 1000;
      this.pausedUntil = this.now() + (res.status === 429 && wait > 0 ? wait : RETRY_MS);
      if (res.status === 401 || res.status === 403) throw new Error(`MDBList rejected the key (${res.status})`);
      if (res.status === 429) throw new Error("MDBList's daily limit is used up");
      throw new Error(`MDBList -> HTTP ${res.status}`);
    }
    const body = await res.json();
    if (!Array.isArray(body)) throw new Error("MDBList sent something unexpected");
    const found = new Map(body.map((item) => [String(item?.ids?.tmdb), item]));
    for (const id of ids) {
      const item = found.get(String(id));
      this.cache[id] = { v: FORMAT, ratings: item ? parseRatings(item, id) : [], at: this.now() };
    }
    this.save();
  }

  /** The two scores a list shows, from the cache only. Undefined when there are none. */
  brief(tmdbId) {
    const ratings = this.held(tmdbId)?.ratings ?? [];
    const critics = ratings.find((r) => r.id === "tomatoes");
    const letterboxd = ratings.find((r) => r.id === "letterboxd");
    if (!critics && !letterboxd) return undefined;
    return {
      ...(critics && { tomatoes: critics.value, ...(critics.certified && { certified: true }) }),
      ...(letterboxd && { letterboxd: letterboxd.value }),
    };
  }

  /** Reads whichever of these films are due, in the background. Never throws. */
  async refresh(films) {
    if (!this.enabled) return;
    await this.load().catch(() => { this.cache ??= {}; });
    for (const f of films) if (f.tmdbId && this.due(f.tmdbId, f)) this.wanted.set(f.tmdbId, f);
    if (this.batch || !this.wanted.size || this.now() < Math.max(this.nextBatch, this.pausedUntil)) return this.batch;
    const ids = [...this.wanted].filter(([id, f]) => this.due(id, f)).map(([id]) => id).slice(0, BATCH);
    for (const id of this.wanted.keys()) if (!ids.length || ids.includes(id)) this.wanted.delete(id);
    if (!ids.length) return;
    this.nextBatch = this.now() + BATCH_GAP_MS;
    return this.start(ids);
  }

  start(ids) {
    this.batch = this.fetch(ids)
      .then(() => this.log(`ratings: read ${ids.length} film(s)`), (err) => this.log(`ratings: ${err.message}`))
      .finally(() => { this.batch = null; });
    return this.batch;
  }

  /**
   * Reads the films nothing is known of, and waits for them. For a list the page seldom asks for
   * again, which would otherwise go without scores until it did. Never throws.
   */
  async fill(films, wait = 8000) {
    if (!this.enabled) return;
    await this.load().catch(() => { this.cache ??= {}; });
    const read = async () => {
      while (this.batch) await this.batch;
      const ids = [...new Set(films.map((f) => f.tmdbId))].filter((id) => id && !this.held(id)).slice(0, BATCH);
      if (ids.length && this.now() >= this.pausedUntil) await this.start(ids);
    };
    let timer;
    await Promise.race([read(), new Promise((resolve) => { timer = setTimeout(resolve, wait); })]);
    clearTimeout(timer);
  }

  /** @returns {Promise<{id:string,value:number,votes:number|null,url:string|null,certified?:boolean}[]>} */
  async forFilm(tmdbId, film = null) {
    if (!this.enabled || !tmdbId) return [];
    await this.load();
    if (!this.due(tmdbId, film)) return this.held(tmdbId).ratings;
    if (!this.inflight.has(tmdbId)) {
      this.inflight.set(tmdbId, this.fetch([tmdbId]).finally(() => this.inflight.delete(tmdbId)));
    }
    try {
      await this.inflight.get(tmdbId);
    } catch (err) {
      const hit = this.held(tmdbId);
      if (!hit) throw err;
      this.log(`ratings: ${err.message}`);
    }
    return this.held(tmdbId)?.ratings ?? [];
  }
}
