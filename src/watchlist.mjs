// The effective watchlist: films starred by their ODEON key (settings.watch) plus films
// followed on TMDB (settings.following) that a listing resolves to.
//
// A starred key matches a listing exactly, by base key ("Big Film - Early Access" matches
// a starred "Big Film"), or, as a fallback, as a prefix followed by a separator.

import { listingId } from "./horizon.mjs";
import { baseKey, extendsKey } from "./titles.mjs";

/**
 * @param {{watch?: string[], following?: {tmdbId:number}[]}} settings
 * @returns {(film: {key:string, title?:string, tmdbId?:number|null, releaseDate?:string}) => boolean}
 */
export function watchMatcher(settings = {}) {
  const keys = new Set(settings.watch ?? []);
  const bases = new Set([...keys].map(baseKey));
  const following = settings.following ?? [];
  const followed = new Set(following.map((f) => f.tmdbId));
  return (film) => {
    if (!film?.key) return false;
    if (keys.has(film.key)) return true;
    if (followed.size) {
      const id = listingId(film, following);
      if (id != null && followed.has(id)) return true;
    }
    if (!keys.size) return false;
    if (bases.has(baseKey(film.title ?? film.key))) return true;
    for (const k of keys) if (extendsKey(film.key, k)) return true;
    return false;
  };
}

/** Whether one film is starred or followed. */
export const isWatched = (settings, film) => watchMatcher(settings)(film);

/** Keys of the films that are starred or followed. */
export function effectiveWatch(settings, films) {
  const watched = watchMatcher(settings);
  return new Set(films.filter(watched).map((f) => f.key));
}
