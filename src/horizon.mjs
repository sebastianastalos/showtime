// Discovery stays separate from the ODEON timetable. Only local screenings can
// turn a follow into a booking alert.
import { londonDate } from "./dates.mjs";
import { isIndian } from "./titles.mjs";

const DAY = 86_400_000;
const milestones = [10, 20, 25, 30, 40, 50, 60, 75, 100];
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
  const pages = [1, 2];
  const jobs = [
    ...pages.map((page) => ({
      page: String(page), region: "GB", with_release_type: "3|2",
      "release_date.gte": start, "release_date.lte": end,
    })),
    ...milestones.map((age) => ({
      "primary_release_date.gte": shiftYear(start, -age),
      "primary_release_date.lte": shiftYear(end, -age),
      sort_by: "vote_count.desc", "vote_count.gte": "300",
    })),
  ];
  const films = new Map();
  let failures = 0;
  // Keep the fan-out bounded even on a cold start.
  for (let i = 0; i < jobs.length; i += 3) {
    const batch = await Promise.allSettled(jobs.slice(i, i + 3).map((q) =>
      tmdb.get("discover/movie", { ...params, ...q })));
    for (const [j, result] of batch.entries()) {
      if (result.status === "rejected") {
        failures++;
        continue;
      }
      const age = milestones[i + j - pages.length];
      let picks = 0;
      for (const movie of result.value.results) {
        if (!valid(movie) || !movie.release_date || films.has(movie.id)) continue;
        const date = age ? shiftYear(movie.release_date, age) : movie.release_date;
        if (date < start || date > end) continue;
        const f = { ...profile(movie), indian: isIndian({ title: movie.title, language: movie.original_language }) };
        // A regional date may be for a re-release. It isn't the original year.
        if (age) Object.assign(f, { anniversary: age, anniversaryDate: date });
        else Object.assign(f, { ukDate: date, originalYear: null, originalDate: null });
        films.set(movie.id, f);
        if (age && ++picks === 2) break;
      }
    }
    if (i === 0 && failures === batch.length) throw new Error("Discovery unavailable");
  }
  return {
    films: [...films.values()].sort((a, b) => (a.ukDate ?? a.anniversaryDate).localeCompare(b.ukDate ?? b.anniversaryDate)),
    partial: failures > 0,
  };
}

function shiftYear(date, offset) {
  const year = Number(date.slice(0, 4)) + offset;
  const day = year + date.slice(4);
  return day.endsWith("-02-29") && iso(day) !== day ? year + "-02-28" : day;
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
