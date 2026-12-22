import { profile } from "./horizon.mjs";
import { titleKey } from "./sources.mjs";

// Enough to rank a film by, even when it isn't certain enough to star.
const score = (movie) => (movie.popularity == null ? {} : { popularity: movie.popularity });

function artworkOnly(options) {
  const [best, next] = options.sort((a, b) => (b.vote_count ?? 0) - (a.vote_count ?? 0));
  if (!best?.poster_path) return null;
  if (next && (best.vote_count ?? 0) < Math.max(100, 10 * (next.vote_count ?? 0))) return null;
  return { tmdbPoster: best.poster_path, ...score(best) };
}

// A year from an anniversary is stronger evidence than a title alone. For
// undated programmes supply artwork only, never an automatic watchlist target.
export function programmeMatch(results, title, year) {
  const key = titleKey(title);
  if (!key) return null;
  const candidates = results.filter((m) => m.title && !m.adult && Number.isSafeInteger(m.id));
  const exact = candidates.filter((m) => titleKey(m.title) === key || titleKey(m.original_title ?? "") === key);
  if (year) {
    const dated = exact.filter((m) => Number(m.release_date?.slice(0, 4)) === year);
    if (dated.length === 1) return { ...profile(dated[0]), ...score(dated[0]) };
    if (dated.length > 1) return artworkOnly(dated);
    const adjacent = exact.filter((m) => Math.abs(Number(m.release_date?.slice(0, 4)) - year) === 1);
    if (adjacent.length) return artworkOnly(adjacent);
    // Regional titles can add a subtitle. Use this only for artwork.
    const base = title.includes(":") && titleKey(title.split(":")[0]);
    const aliases = candidates.filter((m) => base && titleKey(m.title) === base && Number(m.release_date?.slice(0, 4)) === year);
    return aliases.length === 1 && aliases[0].poster_path ? { tmdbPoster: aliases[0].poster_path, ...score(aliases[0]) } : null;
  }
  return artworkOnly(exact);
}

// Cache successful and empty lookups, share in-flight requests and bound the
// combined pressure from scrolling through long programmes in multiple tabs.
export function programmeLookup(tmdb) {
  const cache = new Map();
  const waiting = [];
  let running = 0;
  async function lookup(title, year) {
    if (running >= 3) await new Promise((resolve) => waiting.push(resolve));
    running++;
    try {
      const { results } = await tmdb.get("search/movie", { query: title, language: "en-GB", include_adult: "false" });
      return programmeMatch(results, title, year);
    } finally {
      running--;
      waiting.shift()?.();
    }
  }
  return (title, year) => {
    const key = JSON.stringify([title, year]);
    const entry = cache.get(key);
    if (entry && entry.until > Date.now()) return entry.promise;
    const promise = lookup(title, year).catch((err) => {
      cache.delete(key);
      throw err;
    });
    cache.set(key, { promise, until: Date.now() + 12 * 3600_000 });
    if (cache.size > 512) cache.delete(cache.keys().next().value);
    return promise;
  };
}
