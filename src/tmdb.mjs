// Re-release detection via TMDB. ODEON's catalogue has no original year, so each title
// is looked up once (cached on disk) and a film counts as a re-release when TMDB knows
// it from 3+ years before ODEON's release date, with no same-titled film near that date.
// TMDB's date is the world premiere, so a festival film reaching UK cinemas a year or two
// later is a new release, not a re-release. (TMDB's UK theatrical date would need a second
// request per film.)
// Any failure degrades to "unknown"; it never breaks a check.

import { readJson, writeJson } from "./check.mjs";
import { titleKey } from "./sources.mjs";
import { baseTitle } from "./titles.mjs";

const API = "https://api.themoviedb.org/3/";
const RETRY_MISSES_AFTER_DAYS = 7;
const MAX_LOOKUPS_PER_RUN = 40; // be gentle; the cache fills over a few runs
const RE_RELEASE_YEARS = 3;

const searchText = (title) =>
  title
    .replace(/\((?:[^)]*)\)|\[[^\]]*\]/g, " ") // (80th Anniversary), (Hindi), [Subtitled]
    .replace(/\s+[+&]\s+.*$/, " ") // "+ Q&A", "+ Live Show"
    .replace(/\s[-–:]\s*(?:\d+(?:st|nd|rd|th)\s+anniversary|re-?release|4k).*$/i, " ")
    .replace(/\s+/g, " ")
    .trim();

// "It's A Wonderful Life (80th Anniversary)" -> anniversary 80, search "It's A Wonderful Life";
// "Big Film - Early Access" -> search "Big Film"
export function parseTitle(title) {
  const anniversary = Number(title.match(/\b(\d{2,3})(?:st|nd|rd|th)\s+anniversary\b/i)?.[1]) || null;
  const markers = /\b(re-?release|remaster(?:ed)?|4k|restored|restoration)\b/i.test(title);
  return { search: searchText(baseTitle(title)), anniversary, markers };
}

// Titles whose search changed when event and format labels started being removed. Their
// cached misses were looked up under the old search, so they get a fresh cache entry.
const searchChanged = (title) => searchText(baseTitle(title)) !== searchText(title);

// Other cinemas give no year either, and they show far more old films than ODEON does.
// These settle which of several films with one name is meant.
const RULES_VERSION = 3; // raise it when the rules change, to look up those films and any not found again
const FAMOUS_VOTES = 1000;
const KNOWN_VOTES = 100; // enough when the running time agrees too
// "Saga Movie 2: The Long Road Home" and "Saga the Movie: The Long Road Home" are one film: the
// same first word and a subtitle too long to share by chance.
const inSeries = (title) => {
  const [name, ...rest] = title.split(":");
  const subtitle = titleKey(rest.join(":"));
  return subtitle.split(" ").length >= 4 ? `${titleKey(name).split(" ")[0]}: ${subtitle}` : null;
};
const unheardOf = (r) => r.votes < 10 && r.popularity < 2;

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

  /** @returns {Promise<any>} */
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

  /**
   * Films with exactly this name, or the one in the same series with the same subtitle.
   * With a year, and none found, the one film it's short for instead:
   * a famous one TMDB found by another of its titles ("The Secret World of X", X), or one opening
   * about then with a subtitle or a first part the cinema leaves off ("X", "X: The Beginning", "Star: X").
   */
  async named(search, year = null) {
    const { results = [] } = await this.get("search/movie", { query: search, include_adult: "false", language: "en-GB" });
    const want = titleKey(search);
    const same = results.filter((r) => want && r.release_date && (titleKey(r.title ?? "") === want || titleKey(r.original_title ?? "") === want));
    const close = same.length || !year || !want ? [] : results.filter((r) => {
      const name = titleKey(r.title ?? "");
      if (!name || !r.release_date) return false;
      return (r.vote_count >= FAMOUS_VOTES && want.endsWith(` ${name}`)) ||
        ((/[:–-]/.test(r.title) && name.startsWith(`${want} `) || titleKey(r.title.split(/: | [–-] /).slice(1).join(" ")) === want) && Math.abs(Number(r.release_date.slice(0, 4)) - year) <= 1);
    });
    const series = same.length || close.length || !inSeries(search) ? [] : results.filter((r) => r.release_date && inSeries(r.title ?? "") === inSeries(search));
    return ([close, series].find((list) => list.length === 1) ?? same)
      .map((r) => ({ id: r.id, year: Number(r.release_date.slice(0, 4)), popularity: r.popularity ?? 0, votes: r.vote_count ?? 0, poster: r.poster_path ?? null, language: r.original_language ?? null }));
  }

  /**
   * The older film a cinema means, when the new one with its name is nothing like as long.
   * Two versions of the same length are told apart by the cinema's certificate.
   */
  async byRuntime(current, older, runtime, certificate, { off = 20, near = 10 } = {}) {
    const about = async (r) => {
      const d = await this.get(`movie/${r.id}`, { append_to_response: "release_dates" });
      const uk = d.release_dates?.results?.find((c) => c.iso_3166_1 === "GB")?.release_dates ?? [];
      return { ...r, runtime: d.runtime, certificates: uk.map((c) => c.certification).filter(Boolean) };
    };
    const now = await about(current);
    if (!now.runtime || Math.abs(now.runtime - runtime) <= off) return null;
    const fits = (await Promise.all(older.slice(0, 4).map(about))).filter((r) => r.runtime && Math.abs(r.runtime - runtime) <= near);
    return fits.find((r) => certificate && r.certificates.includes(certificate)) ?? fits[0] ?? null;
  }

  /**
   * @param {string} title
   * @param {number} odeonYear
   * @param {{elsewhere?: boolean, runtime?: number|null, certificate?: string|null, listedId?: number|null}} [o]
   *   elsewhere: another cinema's listing, so perhaps an old film
   *   listedId: the TMDB id the listing itself gives, which beats anything worked out from the title
   */
  async lookup(title, odeonYear, { elsewhere = false, runtime = null, certificate = null, listedId = null } = {}) {
    if (listedId) {
      const film = await this.get(`movie/${Number(listedId)}`, { language: "en-GB" }).catch((err) => {
        if (/HTTP 404/.test(err.message)) return null; // TMDB has since removed it
        throw err;
      });
      if (film) return { originalYear: Number(film.release_date?.slice(0, 4)) || null, poster: film.poster_path ?? null, tmdbId: film.id, language: film.original_language ?? null };
    }
    const { search, anniversary } = parseTitle(title);
    let exact = await this.named(search, elsewhere ? odeonYear : null);
    if (!exact.length && elsewhere) {
      // "Sun & Moon" is searched as "Sun" in case it's "Film & Q&A"; "A Director's The Film" is "The Film".
      const whole = baseTitle(title).replace(/\([^)]*\)/g, " ").replace(/^\S+(?: \S+)?['’]s (?=(?:the|a) )/i, "").trim();
      if (titleKey(whole) !== titleKey(search)) exact = await this.named(whole);
    }
    const explicitYear = Number(title.match(/\(((?:19|20)\d\d)\)/)?.[1]);
    if (!exact.length && (explicitYear || anniversary) && search.includes(":")) {
      // TMDB may know "Film: The First One" as just "Film". Only a famous film from the very year will do.
      const year = explicitYear || odeonYear - anniversary;
      exact = (await this.named(search.split(":")[0].trim())).filter((r) => r.year === year && r.votes >= FAMOUS_VOTES);
    }
    if (!exact.length) return { originalYear: null, poster: null, tmdbId: null, language: null };
    exact.sort((a, b) => b.votes - a.votes || b.popularity - a.popularity);
    if (explicitYear || anniversary) {
      const year = explicitYear || odeonYear - anniversary;
      let match = exact.find((r) => r.year === year);
      // An anniversary run can spill into January. Never relax a printed year
      // or choose between two editions either side of the target.
      if (!match && !explicitYear) {
        const adjacent = exact.filter((r) => Math.abs(r.year - year) === 1);
        if (adjacent.length === 1) match = adjacent[0];
      }
      return { originalYear: match?.year ?? year, poster: match?.poster ?? null, tmdbId: match?.id ?? null, language: match?.language ?? null };
    }
    // A same-titled film released around ODEON's date is the new film itself (or a remake).
    const current = exact.find((r) => r.year === odeonYear) ?? exact.find((r) => Math.abs(r.year - odeonYear) === 1);
    const older = exact.filter((r) => r.year <= odeonYear - RE_RELEASE_YEARS && r.votes >= KNOWN_VOTES);
    const famous = elsewhere && current && older.length && (unheardOf(current)
      ? older.find((r) => r.votes >= FAMOUS_VOTES) ?? (runtime && await this.byRuntime(current, older, runtime, certificate))
      // Against a new film people have heard of, only the old one's own running time will do.
      : runtime && await this.byRuntime(current, older, runtime, certificate, { off: 10, near: 3 }));
    if (famous) return { originalYear: famous.year, poster: famous.poster, tmdbId: famous.id, language: famous.language };
    if (current) return { originalYear: odeonYear, poster: current.poster, tmdbId: current.id, language: current.language };
    const last = exact.find((r) => r.year <= odeonYear - 2);
    return { originalYear: last?.year ?? null, poster: last?.poster ?? null, tmdbId: last?.id ?? null, language: last?.language ?? null };
  }

  /**
   * Annotate catalogue entries in place with {reRelease, originalYear, tmdbPoster, tmdbId, language},
   * looking up at most `budget` uncached titles, in the order given.
   * @param {{key: string, title: string, releaseDate: string, [detail: string]: any}[]} films
   */
  async annotate(films, { dryRun = false, budget = MAX_LOOKUPS_PER_RUN } = {}) {
    const cache = this.cache ?? await readJson(this.cacheFile, {});
    if (!dryRun) this.cache = cache;
    let lookups = 0;
    let dirty = false;
    let failed = null;

    for (const f of films) {
      const odeonYear = Number(f.releaseDate?.slice(0, 4)) || new Date().getFullYear();
      const { anniversary, markers } = parseTitle(f.title);
      const edition = anniversary || /\((?:19|20)\d\d\)/.test(f.title);
      const named = `${f.key}|${odeonYear}${edition ? "|edition2" : ""}${/[^\x00-\x7F]/.test(f.title) ? "|unicode" : ""}${searchChanged(f.title) ? "|base" : ""}${f.elsewhere ? "|elsewhere" : ""}`;
      const id = f.listedId ? `${named}|tmdb${f.listedId}` : named;
      let hit = cache[id] ?? cache[named];
      const stale =
        (hit && !cache[id]) || // found by its title, before its listing gave an id
        (hit && hit.tmdbId == null && Date.now() - Date.parse(hit.at) > RETRY_MISSES_AFTER_DAYS * 864e5) ||
        (hit && !("language" in hit)) || // cached before posters, ids and languages were kept
        (hit && (f.elsewhere || hit.tmdbId == null) && hit.v !== RULES_VERSION); // the old answer stands until it's looked up again

      if (this.enabled && !failed && (!hit || stale) && lookups < budget) {
        try {
          lookups++;
          hit = { ...(await this.lookup(f.title, odeonYear, { elsewhere: Boolean(f.elsewhere), runtime: f.runtime, certificate: f.certificate, listedId: f.listedId })), at: new Date().toISOString(), v: RULES_VERSION };
          if (!dryRun) {
            cache[id] = hit;
            dirty = true;
          }
        } catch (err) {
          failed = err.message; // stop for this run; keep whatever the cache already knows
        }
      }

      let originalYear = hit?.originalYear ?? null;
      if (!originalYear && anniversary) originalYear = odeonYear - anniversary;
      // Decided here rather than cached, so the rule can change without a fresh lookup.
      const reRelease = Boolean((originalYear && originalYear <= odeonYear - RE_RELEASE_YEARS) || anniversary || markers);
      f.reRelease = reRelease;
      f.originalYear = reRelease ? originalYear : null;
      f.tmdbPoster = hit?.poster ?? null; // fallback when ODEON has no poster
      f.tmdbId = hit?.tmdbId ?? null; // for review scores
      f.language = hit?.language ?? null; // the original language, as an ISO 639-1 code
    }

    if (dirty) await writeJson(this.cacheFile, cache);
    if (lookups) this.log(`tmdb: ${lookups} lookup(s)${failed ? `, stopped: ${failed}` : ""}`);
    return { failed, lookups };
  }
}
