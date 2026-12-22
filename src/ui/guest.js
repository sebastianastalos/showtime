// A guest's own stars, Booked marks and listing choices. They live in this browser: the server
// only keeps the owner's, and only the owner's reach Discord.

const KEY = "showtime.guest";
const SHOWS = ["showEvents", "showIndian"];
// What a starred film needs to be shown when no cinema lists it.
const KEPT = ["title", "originalYear", "originalDate", "synopsis", "poster", "tmdbPoster", "backdrop", "indian"];
// What the server may since have learned about it.
const DATED = ["ukDate", "distribution", "reRelease", "backdrop", "scores", "popularity"];
const pick = (f, names) => Object.fromEntries(names.filter((n) => f?.[n] != null).map((n) => [n, f[n]]));

/** @param {string|null} text  as saved; anything unreadable counts as nothing saved */
export function parseGuest(text) {
  let saved;
  try {
    saved = JSON.parse(text ?? "");
  } catch {}
  return {
    stars: (Array.isArray(saved?.stars) ? saved.stars : []).filter((s) => typeof s?.key === "string" && typeof s.title === "string"),
    marks: saved?.marks && typeof saved.marks === "object" && !Array.isArray(saved.marks) ? saved.marks : {},
    shows: pick(saved?.shows, SHOWS),
  };
}
export const readGuest = () => {
  try { return parseGuest(localStorage.getItem(KEY)); } catch { return parseGuest(null); }
};
export function writeGuest(saved) {
  try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { throw new Error("this browser isn't letting Showtime save anything"); }
}

const same = (a, b) => a.key === b.key || (a.tmdbId != null && a.tmdbId === b.tmdbId);
/** A mark goes by the film's TMDB id where it has one, so it survives a change of listing. */
const markKey = (f) => (f.tmdbId ? `tmdb:${f.tmdbId}` : f.key);

export function withStar(saved, film, on) {
  const stars = saved.stars.filter((s) => !same(s, film));
  if (on) stars.push({ key: film.key, tmdbId: film.tmdbId ?? null, ...pick(film, KEPT), ...pick(film, DATED) });
  return { ...saved, stars };
}
export function withMark(saved, film, mark) {
  const marks = { ...saved.marks };
  for (const key of [film.key, markKey(film)]) delete marks[key];
  if (mark) marks[markKey(film)] = { state: mark, at: new Date().toISOString() };
  return { ...saved, marks };
}

/**
 * The server's answer for a guest, with their own choices in it: the shape the owner gets.
 * @param {any} body  GET /api/films
 * @param {ReturnType<typeof parseGuest>} saved
 * @param {any[]} [dated]  films with a UK date, to freshen starred ones no cinema lists yet
 */
export function asGuest(body, saved, dated = []) {
  const markOf = (f) => saved.marks[markKey(f)] ?? null;
  const films = body.films.map((f) => ({ ...f, watched: saved.stars.some((s) => same(s, f)), mark: markOf(f) }));
  const following = saved.stars.filter((s) => s.tmdbId && !films.some((f) => same(s, f))).map((s) => ({
    ...s,
    ...pick(dated.find((f) => f.tmdbId === s.tmdbId), DATED),
    key: `tmdb:${s.tmdbId}`, status: "following", url: `https://www.themoviedb.org/movie/${s.tmdbId}`, watched: true, mark: markOf(s),
  }));
  return { ...body, ...saved.shows, films, following };
}
