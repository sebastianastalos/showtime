// Films with a UK cinema date, which join Upcoming as not here yet. They stay separate
// from the ODEON timetable: only local screenings can turn a follow into a booking alert.
import { londonDate } from "./dates.mjs";
import { isIndian } from "./titles.mjs";

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const valid = (movie) => movie.title && !movie.adult && Number.isSafeInteger(movie.id);

// A cached ODEON listing can temporarily lack metadata. Retain the mapping
// only for the exact listing the user starred, never for a different remake.
export function listingId(film, following) {
  if (!film) return;
  return film.tmdbId ?? following.find((f) => f.localKey === film.key && f.localDate === film.releaseDate)?.tmdbId;
}

export function localProfile(film) {
  return {
    ...profile({ id: film.tmdbId, title: film.title, overview: film.synopsis, poster_path: film.tmdbPoster }),
    originalYear: film.originalYear ?? null, localKey: film.key, localDate: film.releaseDate,
  };
}

export function profile(movie) {
  if (!valid(movie)) throw new Error("Film unavailable");
  return {
    key: `tmdb:${movie.id}`, tmdbId: movie.id, title: movie.title,
    originalYear: Number(movie.release_date?.slice(0, 4)) || null,
    originalDate: movie.release_date || null,
    synopsis: movie.overview ?? "", tmdbPoster: movie.poster_path ?? null,
    status: "following", url: `https://www.themoviedb.org/movie/${movie.id}`,
  };
}

const params = { language: "en-GB", include_adult: "false" };

export async function searchFilms(tmdb, query) {
  const { results } = await tmdb.get("search/movie", { ...params, query });
  return results.filter(valid).map(profile);
}

export async function discover(tmdb, now = Date.now()) {
  const start = londonDate(now);
  const end = iso(now + 180 * DAY);
  const pages = await Promise.allSettled(["1", "2"].map((page) => tmdb.get("discover/movie", {
    ...params, page, region: "GB", with_release_type: "3|2", "release_date.gte": start, "release_date.lte": end,
  })));
  const loaded = pages.filter((p) => p.status === "fulfilled");
  if (!loaded.length) throw new Error("Discovery unavailable");
  const films = new Map();
  for (const movie of loaded.flatMap((p) => p.value.results)) {
    if (!valid(movie) || films.has(movie.id) || !(movie.release_date >= start && movie.release_date <= end)) continue;
    films.set(movie.id, {
      ...profile(movie), indian: isIndian({ title: movie.title, language: movie.original_language }),
      // A regional date may be for a re-release. It isn't the original year.
      ukDate: movie.release_date, originalYear: null, originalDate: null, popularity: movie.popularity ?? null, backdrop: movie.backdrop_path ?? null,
    });
  }
  return { films: [...films.values()].sort((a, b) => a.ukDate.localeCompare(b.ukDate)), partial: loaded.length < pages.length };
}

// Once a day per followed film, independently of whether anyone opens the page.
// The first successful lookup is a baseline. Only newly added UK cinema dates
// warrant an early heads-up. Track failed deliveries until acknowledged.
export async function monitorUK(tmdb, following, state, now, log, notify = true) {
  const today = londonDate(now);
  const active = new Set(following.map((f) => String(f.tmdbId)));
  const uk = state.uk ??= {};
  const removed = Object.keys(uk).filter((id) => !active.has(id));
  for (const id of removed) delete uk[id];
  let changed = removed.length > 0;
  if (!notify) {
    for (const record of Object.values(uk)) {
      if (!record.pending) continue;
      delete record.pending;
      changed = true;
    }
  }
  const due = following.filter((f) => now - (uk[f.tmdbId]?.checkedAt ?? 0) >= DAY)
    .sort((a, b) => (uk[a.tmdbId]?.checkedAt ?? 0) - (uk[b.tmdbId]?.checkedAt ?? 0));
  for (const { tmdbId } of due.slice(0, 4)) {
    try {
      const { results } = await tmdb.get(`movie/${tmdbId}/release_dates`, {});
      const entries = results.find((r) => r.iso_3166_1 === "GB")?.release_dates ?? [];
      const dates = [...new Set(entries.filter((e) => [2, 3].includes(e.type))
        .map((e) => e.release_date.slice(0, 10)).filter((d) => d >= today))].sort();
      const prev = uk[tmdbId];
      let pending;
      if (notify && prev?.dates) {
        // A one-for-one date change updates the guide silently. An unsent
        // message can still follow its replacement to the corrected date.
        const previous = prev.dates.filter((d) => d >= today);
        if (dates.includes(prev.pending)) pending = prev.pending;
        else if (prev.pending || dates.length > previous.length) pending = dates.find((d) => !previous.includes(d));
      }
      uk[tmdbId] = { dates, checkedAt: now, pending };
    } catch (err) {
      log(`Couldn't check UK dates for film ${tmdbId}: ${err.message}`);
      // Give other films a turn and retry in an hour.
      (uk[tmdbId] ??= {}).checkedAt = now - DAY + 3_600_000;
      break;
    }
  }
  return changed || due.length > 0;
}
