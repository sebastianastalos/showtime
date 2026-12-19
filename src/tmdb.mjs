// Re-release detection via TMDB. ODEON's catalogue has no original year, so each title
// is looked up once (cached on disk) and a film counts as a re-release when TMDB knows
// it from 2+ years before ODEON's release date, with no same-titled film near that date.
// Any failure degrades to "unknown"; it never breaks a check.

import { readJson, writeJson } from "./check.mjs";

const API = "https://api.themoviedb.org/3/";
const RETRY_MISSES_AFTER_DAYS = 7;
const MAX_LOOKUPS_PER_RUN = 40; // be gentle; the cache fills over a few runs

// "It's A Wonderful Life (80th Anniversary)" -> anniversary 80, search "It's A Wonderful Life"
export function parseTitle(title) {
  const anniversary = Number(title.match(/\b(\d{2,3})(?:st|nd|rd|th)\s+anniversary\b/i)?.[1]) || null;
  const markers = /\b(re-?release|remaster(?:ed)?|4k|restored|restoration)\b/i.test(title);
  const search = title
    .replace(/\((?:[^)]*)\)|\[[^\]]*\]/g, " ") // (80th Anniversary), (Hindi), [Subtitled]
    .replace(/\s+[+&]\s+.*$/, " ") // "+ Q&A", "+ Live Show"
    .replace(/\s[-–:]\s*(?:\d+(?:st|nd|rd|th)\s+anniversary|re-?release|4k).*$/i, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { search, anniversary, markers };
}

const norm = (s) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export class Tmdb {
  constructor({ key, cacheFile, log = console.log }) {
    this.key = key?.trim();
    this.cacheFile = cacheFile;
    this.log = log;
    this.cache = null;
  }

  get enabled() {
    return Boolean(this.key);
  }

  async get(path, query) {
    const url = new URL(path, API);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const headers = { Accept: "application/json" };
    // v4 "API Read Access Token" is a JWT; v3 "API Key" is 32 hex chars.
    if (this.key.startsWith("eyJ")) headers.Authorization = `Bearer ${this.key}`;
    else url.searchParams.set("api_key", this.key);
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
    if (res.status === 401) throw new Error("TMDB rejected the key (401)");
    if (!res.ok) throw new Error(`TMDB ${url.pathname} -> HTTP ${res.status}`);
    return res.json();
  }

  async lookup(title, odeonYear) {
    const { search } = parseTitle(title);
    const { results = [] } = await this.get("search/movie", { query: search, include_adult: "false", language: "en-GB" });
    const want = norm(search);
    const exact = results
      .filter((r) => r.release_date && (norm(r.title) === want || norm(r.original_title) === want))
      .map((r) => ({ id: r.id, year: Number(r.release_date.slice(0, 4)), popularity: r.popularity ?? 0, votes: r.vote_count ?? 0, poster: r.poster_path ?? null }));
    if (!exact.length) return { originalYear: null, poster: null, tmdbId: null };
    // A same-titled film released around ODEON's date is the new film itself (or a remake).
    const current = exact.find((r) => Math.abs(r.year - odeonYear) <= 1);
    if (current) return { originalYear: odeonYear, poster: current.poster, tmdbId: current.id };
    const older = exact.filter((r) => r.year <= odeonYear - 2).sort((a, b) => b.votes - a.votes || b.popularity - a.popularity);
    return { originalYear: older[0]?.year ?? null, poster: older[0]?.poster ?? null, tmdbId: older[0]?.id ?? null };
  }

  /**
   * Annotate catalogue entries in place with {reRelease, originalYear, tmdbPoster, tmdbId}.
   * @param {{key:string,title:string,releaseDate:string}[]} films
   */
  async annotate(films) {
    this.cache ??= await readJson(this.cacheFile, {});
    let lookups = 0;
    let dirty = false;
    let failed = null;

    for (const f of films) {
      const odeonYear = Number(f.releaseDate?.slice(0, 4)) || new Date().getFullYear();
      const { anniversary, markers } = parseTitle(f.title);
      const id = `${f.key}|${odeonYear}`;
      let hit = this.cache[id];
      const stale =
        (hit && hit.originalYear == null && Date.now() - Date.parse(hit.at) > RETRY_MISSES_AFTER_DAYS * 864e5) ||
        (hit && !("tmdbId" in hit)); // cached before posters and ids were kept

      if (this.enabled && !failed && (!hit || stale) && lookups < MAX_LOOKUPS_PER_RUN) {
        try {
          lookups++;
          hit = { ...(await this.lookup(f.title, odeonYear)), at: new Date().toISOString() };
          this.cache[id] = hit;
          dirty = true;
        } catch (err) {
          failed = err.message; // stop for this run; keep whatever the cache already knows
        }
      }

      let originalYear = hit?.originalYear ?? null;
      if (!originalYear && anniversary) originalYear = odeonYear - anniversary;
      const reRelease = Boolean((originalYear && originalYear <= odeonYear - 2) || anniversary || markers);
      f.reRelease = reRelease;
      f.originalYear = reRelease ? originalYear : null;
      f.tmdbPoster = hit?.poster ?? null; // fallback when ODEON has no poster
      f.tmdbId = hit?.tmdbId ?? null; // for review scores
    }

    if (dirty) await writeJson(this.cacheFile, this.cache);
    if (lookups) this.log(`tmdb: ${lookups} lookup(s)${failed ? `, stopped: ${failed}` : ""}`);
    return { failed };
  }
}
