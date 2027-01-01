// Showtimes for one film, read on demand for the page's details sheet.
// ODEON serves showtimes per business date (all films at the site), so each date's
// response is cached briefly and shared between films.

import { businessDate } from "./dates.mjs";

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
// Kinds of showing, grouped with the format on the page ("Standard, Kids").
const KINDS = [
  [/^odeon kids/i, "Kids"],
  [/relaxed|autism/i, "Relaxed"],
];
// What the showing offers, drawn as small icons.
const FEATURES = [
  [/subtit/i, "subtitled"],
  [/audio desc/i, "audio-described"],
  [/luxe|recliner/i, "recliners"],
  [/wheelchair/i, "wheelchair"],
  [/flash/i, "flashing-lights"],
];

/** ODEON's showings for one business date, in the page's shape: the ones kept that haven't started. */
function readDay(body, keep, now) {
  const attrs = new Map((body.relatedData?.attributes ?? []).map((a) => [a.id, a.name?.text?.trim() ?? ""]));
  const screens = new Map((body.relatedData?.screens ?? []).map((s) => [s.id, s.name?.text ?? ""]));
  return body.showtimes
    .filter((s) => keep(s) && Date.parse(s.schedule.startsAt) > now)
    .map((s) => {
      const names = s.attributeIds.map((a) => attrs.get(a) ?? "");
      const has = (re) => names.some((n) => re.test(n));
      const format = FORMATS.find(([re]) => has(re))?.[1] ?? "Standard";
      const kinds = KINDS.filter(([re]) => has(re)).map(([, label]) => label);
      if (s.requires3dGlasses) kinds.unshift("3D");
      // ODEON's own booking flow: seat picker for allocated seating, ticket picker otherwise.
      const page = s.isAllocatedSeating === false ? "ticket-picker" : "seat-picker";
      return {
        id: s.id,
        startsAt: s.schedule.startsAt,
        endsAt: s.schedule.filmEndsAt ?? s.schedule.endsAt ?? null, // the film itself, after the ads
        format,
        kinds,
        features: FEATURES.filter(([re]) => has(re)).map(([, id]) => id),
        soldOut: Boolean(s.isSoldOut),
        screen: screens.get(s.screenId) ?? null,
        bookUrl: `https://www.odeon.co.uk/ticketing/${page}/?showtimeId=${encodeURIComponent(s.id)}`,
      };
    })
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
}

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
    // Don't cache failures, except a date ODEON says it doesn't have: asking again at once won't help.
    promise.catch((err) => { if (err.status !== 404) days.delete(id); });
    for (const [k, v] of days) if (Date.now() - v.at > TTL_MS) days.delete(k);
    return promise;
  }

  /**
   * @param {string[]} filmIds  every ODEON id behind the title
   * @param {string[]} dates    business dates with screenings, sorted
   * @param {string[]} siteIds
   */
  async function forFilm(filmIds, dates, siteIds) {
    const ids = new Set(filmIds);
    // Until early morning, yesterday's business date still holds its after-midnight showings.
    const today = businessDate();
    const wanted = dates.filter((d) => d >= today);
    const slice = wanted.slice(0, MAX_DAYS);
    const results = new Array(slice.length);
    const failed = []; // one bad date must not cost the others their times
    let failure = null;
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, slice.length) }, async () => {
        while (next < slice.length) {
          const i = next++;
          try {
            results[i] = await day(slice[i], siteIds);
          } catch (err) {
            failure ??= err;
            failed.push(slice[i]);
          }
        }
      }),
    );

    if (failure && failed.length === slice.length) throw failure;

    const now = Date.now();
    const out = [];
    for (const [i, body] of results.entries()) {
      if (!body) continue;
      const showtimes = readDay(body, (s) => ids.has(s.filmId), now);
      if (showtimes.length) out.push({ date: slice[i], showtimes });
    }
    return { days: out, more: wanted.length > MAX_DAYS, ...(failed.length && { failed: failed.sort() }) };
  }

  /** Every film's showings on one date, as ODEON film id -> showings. One request at most. */
  forFilm.onDay = async (date, siteIds) => {
    const body = await day(date, siteIds);
    const film = new Map(body.showtimes.map((s) => [s.id, s.filmId]));
    const out = new Map();
    for (const s of readDay(body, () => true, Date.now())) {
      const id = film.get(s.id);
      if (!out.has(id)) out.set(id, []);
      out.get(id).push(s);
    }
    return out;
  };
  return forFilm;
}

// How full each showtime is. One request per showtime, so the page asks only for the
// times it is showing, answers are cached and shared, and ODEON never sees more than
// SEAT_CONCURRENCY of these at once however many pages are open: the alert loop shares
// the same client and home IP, so it must never look like a scraper.
const SEATS_TTL_MS = 5 * 60_000;
const SEAT_CONCURRENCY = 3;
export const MAX_SEAT_IDS = 60;
// Requests waiting for a slot. Each page request queues at most CONCURRENCY at once, so
// this allows a handful of open pages; past it, new requests are refused, not queued.
export const MAX_SEAT_QUEUE = 24;
const busy = () => Object.assign(new Error("Too many seat requests at once; try again shortly"), { code: "BUSY" });

export function createSeats(getOdeon) {
  const cache = new Map(); // showtimeId -> {at, promise}
  let running = 0;
  const waiting = [];
  const limited = async (fn) => {
    if (running >= SEAT_CONCURRENCY) {
      if (waiting.length >= MAX_SEAT_QUEUE) throw busy();
      await new Promise((resolve) => waiting.push(resolve));
    }
    running++;
    try {
      return await fn();
    } finally {
      running--;
      waiting.shift()?.();
    }
  };

  const cached = (id) => {
    const hit = cache.get(id);
    return hit && Date.now() - hit.at < SEATS_TTL_MS ? hit.promise : null;
  };

  function one(id) {
    const hit = cached(id);
    if (hit) return hit;
    const odeon = getOdeon();
    if (!odeon) return Promise.reject(new Error("Showtime hasn't connected to ODEON yet"));
    const promise = limited(() => odeon.seatAvailability(id)).then(({ seatAvailabilities = [], isSoldOut }) => {
      let available = 0;
      let blocked = 0;
      for (const { status } of seatAvailabilities) {
        if (status === "Available") available++;
        else if (status === "Broken") blocked++; // can't be sold, so not part of the house
      }
      const total = seatAvailabilities.length - blocked;
      return { available: isSoldOut ? 0 : available, total, soldOut: Boolean(isSoldOut) };
    });
    cache.set(id, { at: Date.now(), promise });
    promise.catch(() => cache.delete(id));
    if (cache.size > 2000) for (const [k, v] of cache) if (Date.now() - v.at > SEATS_TTL_MS) cache.delete(k);
    return promise;
  }

  /**
   * Rejects with code BUSY, before asking ODEON anything, when the queue is full and
   * an answer isn't cached.
   * @param {string[]} ids  @returns {Promise<Record<string, {available:number,total:number,soldOut:boolean}|null>>}
   */
  return async function seats(ids) {
    if (waiting.length >= MAX_SEAT_QUEUE && !ids.every(cached)) throw busy();
    /** @type {Record<string, any>} */
    const out = {};
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, ids.length) }, async () => {
        while (next < ids.length) {
          const id = ids[next++];
          out[id] = await one(id).catch(() => null); // one failure shouldn't hide the rest
        }
      }),
    );
    return out;
  };
}
