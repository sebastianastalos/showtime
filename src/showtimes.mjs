// Showtimes for one film, read on demand for the page's details sheet.
// ODEON serves showtimes per business date (all films at the site), so each date's
// response is cached briefly and shared between films.

const TTL_MS = 5 * 60_000;
const MAX_DAYS = 14; // the sheet links to ODEON for anything further out
const CONCURRENCY = 4;

// Premium formats, best first. A showing gets the first one its attributes name.
const FORMATS = [
  [/^dolby/i, "Dolby Cinema"],
  [/^isense/i, "iSense"],
  [/^infinity vision/i, "Infinity Vision"],
  [/^imax/i, "IMAX"],
  [/^laser/i, "Laser"],
];
const FLAGS = [
  [/subtit/i, "Subtitled"],
  [/^odeon kids/i, "Kids"],
  [/relaxed|autism/i, "Relaxed"],
];

/**
 * @param {() => import("./odeon.mjs").Odeon | null} getOdeon  the loop's shared client
 */
export function createShowtimes(getOdeon) {
  const days = new Map(); // `${siteIds}|${date}` -> {at, promise}

  function day(date, siteIds) {
    const id = `${siteIds.join(",")}|${date}`;
    const hit = days.get(id);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.promise;
    const odeon = getOdeon();
    if (!odeon) return Promise.reject(new Error("Showtime hasn't connected to ODEON yet"));
    const promise = odeon.showtimes(date, siteIds);
    days.set(id, { at: Date.now(), promise });
    promise.catch(() => days.delete(id)); // don't cache failures
    for (const [k, v] of days) if (Date.now() - v.at > TTL_MS) days.delete(k);
    return promise;
  }

  /**
   * @param {string[]} filmIds  every ODEON id behind the title
   * @param {string[]} dates    business dates with screenings, sorted
   * @param {string[]} siteIds
   */
  return async function forFilm(filmIds, dates, siteIds) {
    const ids = new Set(filmIds);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
    const wanted = dates.filter((d) => d >= today);
    const slice = wanted.slice(0, MAX_DAYS);
    const results = new Array(slice.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, slice.length) }, async () => {
        while (next < slice.length) {
          const i = next++;
          results[i] = await day(slice[i], siteIds);
        }
      }),
    );

    const now = Date.now();
    const out = [];
    for (const [i, body] of results.entries()) {
      const attrs = new Map((body.relatedData?.attributes ?? []).map((a) => [a.id, a.name?.text?.trim() ?? ""]));
      const screens = new Map((body.relatedData?.screens ?? []).map((s) => [s.id, s.name?.text ?? ""]));
      const showtimes = body.showtimes
        .filter((s) => ids.has(s.filmId) && Date.parse(s.schedule.startsAt) > now)
        .map((s) => {
          const names = s.attributeIds.map((a) => attrs.get(a) ?? "");
          const format = FORMATS.find(([re]) => names.some((n) => re.test(n)))?.[1] ?? "Standard";
          const flags = FLAGS.filter(([re]) => names.some((n) => re.test(n))).map(([, label]) => label);
          if (s.requires3dGlasses) flags.unshift("3D");
          // ODEON's own booking flow: seat picker for allocated seating, ticket picker otherwise.
          const page = s.isAllocatedSeating === false ? "ticket-picker" : "seat-picker";
          return {
            id: s.id,
            startsAt: s.schedule.startsAt,
            format,
            flags,
            soldOut: Boolean(s.isSoldOut),
            screen: screens.get(s.screenId) ?? null,
            bookUrl: `https://www.odeon.co.uk/ticketing/${page}/?showtimeId=${encodeURIComponent(s.id)}`,
          };
        })
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
      if (showtimes.length) out.push({ date: slice[i], showtimes });
    }
    return { days: out, more: wanted.length > MAX_DAYS };
  };
}
