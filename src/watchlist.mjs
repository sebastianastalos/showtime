// The effective watchlist: films starred by their ODEON key (settings.watch) plus films
// followed on TMDB (settings.following) that a listing resolves to.
//
// A starred key matches a listing exactly, by base key ("Big Film - Early Access" matches
// a starred "Big Film"), or, as a fallback, as a prefix followed by a separator.
//
// Booked marks (settings.marks) follow the same matching, so detection and the page agree
// on which listings a mark covers. Booked silences the last-chance alert and leaves the
// star alone.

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

export const MARK_STATES = ["booked"];

/** settings.marks with anything malformed left out; settings from before marks have none. */
function validMarks(settings) {
  const marks = settings?.marks;
  if (!marks || typeof marks !== "object" || Array.isArray(marks)) return [];
  return Object.entries(marks).filter(([k, m]) => k && MARK_STATES.includes(m?.state));
}

/** Whether the mark saved under `markKey` covers the listing `key` (with `title`). */
const covers = (markKey, key, title = key) => markKey === key || baseKey(markKey) === baseKey(title) || extendsKey(key, markKey);

/**
 * The mark that applies to a film, as {key, state, at}, or null: one saved under its own
 * key first, then one saved under a related listing's key, then under its TMDB id.
 * @param {{marks?: Record<string, {state: string, at?: string}>}} settings
 * @returns {(film: {key:string, title?:string, tmdbId?:number|null}) => {key:string, state:"booked", at?:string}|null}
 */
export function markMatcher(settings = {}) {
  const marks = validMarks(settings);
  if (!marks.length) return () => null;
  const found = ([key, m]) => ({ key, state: m.state, at: m.at });
  return (film) => {
    if (!film?.key) return null;
    const exact = marks.find(([k]) => k === film.key);
    if (exact) return found(exact);
    const related = marks.find(([k]) => !k.startsWith("tmdb:") && covers(k, film.key, film.title));
    if (related) return found(related);
    const followed = film.tmdbId != null && marks.find(([k]) => k === `tmdb:${film.tmdbId}`);
    return followed ? found(followed) : null;
  };
}

/**
 * settings.marks after marking `key` (a listing key or "tmdb:<id>"): `state` replaces any
 * mark covering the same film, and null clears them.
 * @param {Record<string, {state: string, at?: string}>|undefined} marks
 * @param {string} key
 * @param {"booked"|null} state
 * @param {string} at  ISO time
 */
export function withMark(marks, key, state, at) {
  const next = Object.fromEntries(validMarks({ marks }).filter(([k]) => !covers(k, key) && !covers(key, k)));
  if (state) next[key] = { state, at };
  return next;
}
