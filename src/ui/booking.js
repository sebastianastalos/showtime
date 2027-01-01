// Pure page logic, kept free of the DOM so the tests can import it.

// Keep the timetable intact. A later seat refresh can reopen a full screening.
// Poster sizes each image server offers: [pixels wide it really sends, what to ask for].
const ODEON_SIZES = [[335, 300], [415, 400], [520, 500], [650, 600], [810, 780], [1010, 1000]];
const TMDB_SIZES = [[342, "w342"], [500, "w500"], [780, "w780"]];
const smallest = (sizes, need) => (sizes.find(([px]) => px >= need) ?? sizes.at(-1))[1];

/** ODEON's and TMDB's poster addresses, or failing both a cinema's own, sized for `css` pixels wide on this screen with a little to spare. */
export function posterUrls(f, css, dpr = 1) {
  const need = css * dpr * 1.2;
  return {
    odeon: f.poster ? f.poster.replace(/([?&]width=)\d+/, `$1${smallest(ODEON_SIZES, need)}`) : null,
    tmdb: f.tmdbPoster ? `https://image.tmdb.org/t/p/${smallest(TMDB_SIZES, need)}${f.tmdbPoster}` : null,
    own: f.art ?? null,
  };
}

/** A backdrop's addresses, for the browser to choose from by screen. The widest is cropped to 16:9. */
export function backdropUrls(path) {
  const at = (size) => `https://image.tmdb.org/t/p/${size}${path}`;
  return { src: at("w1280"), small: at("w780"), srcset: `${at("w780")} 780w, ${at("w1280")} 1280w, ${at("w1920_and_h1080_bestv2")} 1920w` };
}

// Other cinemas' showings arrive with whatever their own site says about seats.
export function withAvailability(showing, availability) {
  if (showing.venue && showing.venue !== "odeon") return { ...showing, bookUrl: showing.soldOut ? null : showing.bookUrl };
  const { available, total, soldOut } = availability ?? {};
  const seat = total > 0 ? { available, pct: Math.round(((total - available) / total) * 100) } : null;
  const full = showing.soldOut || soldOut || seat?.available === 0;
  return { ...showing, seat, soldOut: full, bookUrl: full ? null : showing.bookUrl };
}

// Calendar downloads use the advertised times including trailers. A release reminder
// is an all-day event with no local venue or implication of a ticket.
export function calendarEvent(film, showing, cinema) {
  const escape = (value) => String(value).replace(/[\\,;]/g, "\\$&").replace(/\r\n?|\n/g, "\\n");
  const timestamp = (time) => new Date(time).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = (film.releaseDate ?? film.distribution?.date ?? film.ukDate)?.slice(0, 10);
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Showtime//Cinema//EN", "BEGIN:VEVENT",
    "UID:" + encodeURIComponent(showing?.id ?? film.key + "-" + day) + "@showtime",
    "DTSTAMP:" + timestamp(Date.now()),
    "SUMMARY:" + escape(showing ? film.title : film.title + " release date"),
  ];
  if (showing) {
    lines.push("DTSTART:" + timestamp(showing.startsAt));
    if (showing.endsAt) lines.push("DTEND:" + timestamp(showing.endsAt));
    lines.push("LOCATION:" + escape(cinema));
  } else {
    lines.push("DTSTART;VALUE=DATE:" + day.replaceAll("-", ""), "TRANSP:TRANSPARENT");
  }
  lines.push("END:VEVENT", "END:VCALENDAR");
  // Fold at 75 octets without splitting a Unicode code point.
  const encoder = new TextEncoder();
  return lines.map((line) => {
    let length = 0, result = "";
    for (const char of line) {
      const size = encoder.encode(char).length;
      if (length + size > 75) {
        result += "\r\n ";
        length = 1;
      }
      result += char;
      length += size;
    }
    return result;
  }).join("\r\n") + "\r\n";
}

// ---------- page addresses ----------
// The hash keeps the view: "#favourites", "#films/2027-01", "#films?q=dune", "#favourites/film/<key>",
// "#cinemas/<cinema id>". Filters follow as a query: "#films/now?sort=popular&cinemas=odeon,road",
// "#favourites?show=sale", and "?day=2027-01-09" on a cinema or a film.
// A film key is one encoded segment, so it may hold any character.
export const PAGES = ["films", "cinemas", "imax", "favourites", "settings"];
const PERIOD = /^(now|upcoming|rereleases|\d{4}-(0[1-9]|1[0-2]))$/;
const DAY = /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/;
const SHOW = /^(sale|now|await|track)$/;
const CINEMA = /^[a-z0-9-]+$/;

export function parseRoute(hash) {
  const raw = String(hash ?? "").replace(/^#/, "");
  const at = raw.indexOf("?");
  const path = at < 0 ? raw : raw.slice(0, at);
  const params = new URLSearchParams(at < 0 ? "" : raw.slice(at + 1));
  const parts = path.split("/").filter(Boolean);
  const route = { page: "films", period: null, q: params.get("q")?.trim() || "", film: null };
  if (PAGES.includes(parts[0])) route.page = parts.shift();
  else if (parts[0] === "horizon") { // an old address: those films are in Upcoming now
    parts.shift();
    route.period = "upcoming";
  }
  if (route.page === "films" && PERIOD.test(parts[0] ?? "")) route.period = parts.shift();
  if (route.page === "cinemas") route.cinema = parts[0] && parts[0] !== "film" && CINEMA.test(parts[0]) ? parts.shift() : null;
  if (parts[0] === "film" && parts[1]) {
    try {
      route.film = decodeURIComponent(parts[1]);
    } catch {
      route.film = null;
    }
  }
  if (route.page !== "films") route.q = "";
  // Filters are only there when the address names them.
  const day = params.get("day") ?? "";
  if ((route.film || route.page === "cinemas") && DAY.test(day)) route.day = day;
  const show = params.get("show") ?? "";
  if (route.page === "favourites" && SHOW.test(show)) route.show = show;
  if (route.page === "films") {
    if (params.get("sort") === "popular") route.popular = true;
    const cinemas = (params.get("cinemas") ?? "").split(",").filter((id) => CINEMA.test(id));
    if (cinemas.length) route.cinemas = cinemas;
  }
  return route;
}

export function formatRoute({ page = "films", period = null, q = "", film = null, cinema = null, day = null, show = null, popular = false, cinemas = null } = {}) {
  const parts = page === "films" ? (period && !q && PERIOD.test(period) ? ["films", period] : []) : [page];
  if (page === "cinemas" && cinema) parts.push(cinema);
  if (film) parts.push("film", encodeURIComponent(film));
  const films = page === "films";
  const params = new URLSearchParams({
    ...(films && q && { q }),
    ...(films && popular && { sort: "popular" }),
    ...(films && cinemas?.length && { cinemas: cinemas.join(",") }),
    ...(page === "favourites" && show && { show }),
    ...((film || page === "cinemas") && day && { day }),
  }).toString().replaceAll("%2C", ",");
  const query = params && "?" + params;
  const path = parts.join("/") || (query ? "films" : "");
  return path || query ? "#" + path + query : "";
}

// ---------- cinemas ----------
/**
 * A film as the chosen cinemas have it: its dates there, or null when none of them has it.
 * `chosen` is a set of cinema ids, or null for all of them.
 */
export function atCinemas(f, chosen) {
  if (!chosen) return f;
  const at = Object.entries(f.at ?? {}).filter(([id]) => chosen.has(id));
  if (at.length) {
    const dates = at.flatMap(([, range]) => range).sort();
    return { ...f, at: Object.fromEntries(at), status: "bookable", firstDate: dates[0], lastDate: dates.at(-1) };
  }
  // ODEON has it in its catalogue without times.
  return chosen.has("odeon") && !f.elsewhere && f.status !== "following" && !f.at?.odeon
    ? { ...f, at: {}, status: "upcoming", firstDate: null, lastDate: null } : null;
}

/**
 * Films shared out between the page's lists, each in one only. What you can see now stays
 * together, old and new; after that, re-releases are apart from new films. One due before
 * `since` is in none of them.
 */
export function sortFilms(films, isShowing, since) {
  const lists = { now: [], upcoming: [], rereleases: [] };
  for (const f of films) {
    if (isShowing(f)) lists.now.push(f);
    else if (f.reRelease && (f.status === "bookable" || dueDate(f) >= since)) lists.rereleases.push(f);
    else if (!f.reRelease && dueDate(f) >= since) lists.upcoming.push(f);
  }
  return lists;
}

/** Upcoming by month, as YYYY-MM. A film just released that still awaits tickets is under this month, `thisMonth`. */
export function releaseGroups(films, thisMonth) {
  const months = new Map();
  for (const film of films) {
    const due = dueDate(film).slice(0, 7);
    const ym = due < thisMonth ? thisMonth : due;
    if (!months.has(ym)) months.set(ym, []);
    months.get(ym).push(film);
  }
  return months;
}

/** "50" for a 50th anniversary, from the distributors' schedule or the title itself. */
export const anniversaryOf = (f) => f.distribution?.age || Number(f.title.match(/\b(\d{2,3})(?:st|nd|rd|th) anniversary\b/i)?.[1]) || null;

/** The date a film is filed under: its UK date, its first showing once bookable, else its release. */
export function dueDate(f) {
  return (f.status === "following" ? f.distribution?.date ?? f.ukDate : f.status === "bookable" ? f.firstDate : f.releaseDate)?.slice(0, 10) ?? null;
}

// ---------- search ----------
/**
 * How far a search beyond your cinemas has got. It starts by itself, once typing pauses, when
 * nothing `local` matches; otherwise it waits to be asked. `request` is that search, once begun.
 * @returns {"off" | "offer" | "searching" | "failed" | "done"}
 */
export function searchStage({ query, local, request, discovery }) {
  if (!discovery) return "off";
  if (!request) return !local && query.trim().length > 1 ? "searching" : "offer";
  return request.loading ? "searching" : request.error ? "failed" : "done";
}

// ---------- showing state ----------
const utcDay = (iso) => Date.parse(iso.slice(0, 10) + "T00:00:00Z");
const dayDiff = (from, to) => Math.round((utcDay(to) - utcDay(from)) / 86_400_000);

/** "Today" or "Tomorrow", counted from `today`, or null for any other day. */
export const dayName = (date, today) => ["Today", "Tomorrow"][dayDiff(today, date)] ?? null;

// A showing film whose last listed date is close, while the cinema already lists later
// days for other films. Without that second test every film would look like it is ending
// the day before the next week's listings go up. Today and tomorrow only, so it stays rare.
export function lastShowing(film, today, listedUntil, withinDays = 1) {
  const last = film?.lastDate?.slice(0, 10);
  if (film?.status !== "bookable" || !last || !listedUntil || last < today) return null;
  if (listedUntil.slice(0, 10) <= last) return null;
  return dayDiff(today, last) <= withinDays ? last : null;
}

// ---------- titles ----------
// ODEON lists some titles in capitals: show those in title case. Others capitalise every
// word: lower only the joining words in the middle ("Bonnie and Clyde").
const SMALL = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "in", "of", "on", "or", "the", "to", "vs", "with"]);
const JOINING = /^(And|Of|Or|The)$/;
export function displayTitle(title) {
  if (!/[A-Z]/.test(title)) return title;
  const capitals = !/[a-z]/.test(title);
  return title
    .split(/(\s+)/)
    .map((word, i, all) => {
      const bare = word.replace(/[^A-Za-z]/g, "");
      if (!bare) return word;
      const before = all.slice(0, i).join("");
      const opens = !/[A-Za-z]/.test(before) || /[:\-–—]\s*$/.test(before);
      if (!capitals) return JOINING.test(word) && !opens && i < all.length - 1 && !/['’]s\s+$/.test(before) ? word.toLowerCase() : word; // "A Director's The Film"
      if (word.includes(".") || /^[IVXLC]+$/.test(bare) || !/[AEIOUY]/.test(bare)) return word; // A.D., II, BTS
      const lower = word.toLowerCase();
      if (!opens && SMALL.has(lower.replace(/[^a-z]/g, ""))) return lower;
      return lower.replace(/[a-z]/, (c) => c.toUpperCase());
    })
    .join("");
}

// The next few showings that haven't started: the rest of today, else the next day with any.
export function nextShowings(days, now = Date.now(), limit = 3) {
  for (const day of days ?? []) {
    const left = day.showtimes
      .filter((s) => Date.parse(s.startsAt) > now)
      .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
    if (left.length) return { date: day.date, showings: left.slice(0, limit), more: left.length - Math.min(limit, left.length) };
  }
  return null;
}

/**
 * How the favourites on Films fill the width: one row of as many cards as fit, so the
 * listings stay in view. Sizes are in rem, so larger text gets fewer, wider cards.
 */
export function favouriteGrid(count, width, { min = 15.25, roomy = 21, gap = 0.75 } = {}) {
  const fitting = (card) => Math.max(1, Math.floor((width + gap) / (card + gap)));
  const columns = Math.min(fitting(min), Math.max(count, fitting(roomy)));
  return { columns, shown: Math.min(count, columns) };
}
