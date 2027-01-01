// Other cinemas beside the ODEON one: their films, times, seats and booking links.
//
// Which cinemas, and how to read each, comes from a private JSON file beside state.json
// (CINEMAS_FILE), never from code. Each has a `type`, the kind of site it runs on:
//   boxoffice  the Boxoffice/Webedia platform several chains share (JSON)
//   spektrix   a listing page with Spektrix booking buttons, plus the site's own seat counts
//   jacro      a listing page made by the Jacro/TaPoS WordPress plugin
//   glitterfish  a Glitterfish site, whose pages load the whole programme as one file
//   showtimes  showtimes-api.com, a listings service, for a cinema whose own site can't be read
//
// The file's `imax` list holds cinemas further away that can project IMAX 70mm film. They
// have a page of their own, and a part of a film's; they add no films to the listings.
//
// None of this can affect alerts: they come from check.mjs, which only knows ODEON.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { businessDate, londonDate } from "./dates.mjs";
import { plain, readBytes, readCapped, titleKey } from "./sources.mjs";
import { readJson, writeJson } from "./store.mjs";
import { baseTitle, filmKey } from "./titles.mjs";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const READ_EVERY = 2 * HOUR; // how often a cinema's programme is read when nobody is looking
const RETRY_AFTER = 30 * MINUTE;
const FRESH_FOR = 15 * MINUTE; // opening a film reads it again if it's older than this
const SEATS_FOR = 5 * MINUTE;
const KEEP_FOR = 24 * HOUR; // how long an outage keeps the last programme
const TIMEOUT = 12_000;
const WAIT_FOR_FRESH = 3_000; // ... but the page never waits longer than this for it
const MAX_BYTES = 4 * 1024 * 1024;
const RUNTIME_GUARD_MIN = 20; // same title, running times further apart than this: different films
export const MAIN = "odeon";

// ---------- configuration ----------

const TYPES = new Set(["boxoffice", "spektrix", "jacro", "glitterfish", "showtimes"]);
const LOGO_TYPES = { ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp" };
const slug = (name) => titleKey(name).replaceAll(" ", "-");
const isHttp = (url) => {
  try {
    return ["http:", "https:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
};

// A picture's address on a cinema's page: https, at a named host.
const picture = (url) => {
  try {
    const { protocol, hostname, href } = new URL(url);
    return protocol === "https:" && /\.[a-z]{2,}$/i.test(hostname) ? href : null;
  } catch {
    return null;
  }
};

const isPlace = (at) => Array.isArray(at) && at.length === 2 && Math.abs(at[0]) <= 90 && Math.abs(at[1]) <= 180 && at.every(Number.isFinite);

// A logo's own colours: [mark, ground], or just [ground] when the file is drawn as it is.
// They go into a stylesheet, so nothing but #rrggbb.
const isColours = (list) => Array.isArray(list) && [1, 2].includes(list.length) && list.every((c) => /^#[0-9a-f]{6}$/i.test(c));

/** Width / height of an SVG or PNG, so the page can size every logo to look equally large. */
export function aspectOf(file, bytes) {
  if (extname(file).toLowerCase() === ".png" && bytes.length > 24) return bytes.readUInt32BE(16) / bytes.readUInt32BE(20);
  const box = bytes.toString("utf8", 0, 4096).match(/viewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/);
  return box && Number(box[2]) ? Number(box[1]) / Number(box[2]) : 1;
}

/** Checks one entry, so a typo stops the app at startup rather than hiding a cinema. */
function readEntry(entry, i, imax = false) {
  const at = `${imax ? "imax" : "cinema"} ${i + 1}${entry?.name ? ` ("${entry.name}")` : ""} in CINEMAS_FILE`;
  if (typeof entry?.name !== "string" || !slug(entry.name)) throw new Error(`${at} needs a name`);
  if (!TYPES.has(entry.type)) throw new Error(`${at} needs a type: ${[...TYPES].join(", ")}`);
  if (!isHttp(entry.url)) throw new Error(`${at} needs a url`);
  if (entry.type === "boxoffice" && !/^[A-Z0-9]+$/i.test(entry.site ?? "")) throw new Error(`${at} needs a site id`);
  if (entry.type === "showtimes" && !/^\d+$/.test(entry.site ?? "")) throw new Error(`${at} needs its showtimes-api.com id as "site"`);
  if (entry.at !== undefined && !isPlace(entry.at)) throw new Error(`${at} needs "at" as [latitude, longitude]`);
  if (entry.colours !== undefined && !isColours(entry.colours)) throw new Error(`${at} needs "colours" as ["#rrggbb", "#rrggbb"]`);
  if (imax && entry.type !== "showtimes") throw new Error(`${at} needs the type showtimes`);
  const patterns = (list) => (list ?? []).map((p) => new RegExp(p, "i"));
  return {
    ...(imax && { imax, screen: entry.screen ? new RegExp(entry.screen, "i") : null, place: entry.place ?? null }),
    id: slug(entry.name), name: entry.name, short: entry.short || entry.name, type: entry.type, url: entry.url,
    site: entry.site ?? null, logo: entry.logo ?? null, wordmark: Boolean(entry.wordmark), initial: Number(entry.initial) || null, colours: entry.colours ?? null, pin: entry.pin ?? null,
    at: entry.at ?? null, exclude: patterns(entry.exclude), events: patterns(entry.events),
  };
}

/**
 * Reads CINEMAS_FILE. Null when there isn't one: Showtime then shows ODEON alone.
 * Logos are files in a `logos` folder beside it.
 */
export async function loadVenues(file) {
  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
  const config = JSON.parse(raw);
  const venues = (config.cinemas ?? []).map((entry, i) => readEntry(entry, i));
  const imax = (config.imax ?? []).map((entry, i) => readEntry(entry, i, true));
  if (!venues.length && !imax.length) return null;
  const main = { id: MAIN, name: config.odeon?.name ?? "ODEON", short: config.odeon?.short ?? "ODEON", logo: config.odeon?.logo ?? null, wordmark: Boolean(config.odeon?.wordmark), initial: Number(config.odeon?.initial) || null, colours: config.odeon?.colours ?? null, pin: config.odeon?.pin ?? null, at: config.odeon?.at ?? null };
  if (main.at && !isPlace(main.at)) throw new Error('odeon in CINEMAS_FILE needs "at" as [latitude, longitude]');
  if (main.colours && !isColours(main.colours)) throw new Error('odeon in CINEMAS_FILE needs "colours" as ["#rrggbb", "#rrggbb"]');
  const ids = [MAIN, ...venues.map((v) => v.id), ...imax.map((v) => v.id)];
  if (new Set(ids).size !== ids.length) throw new Error("two cinemas in CINEMAS_FILE have the same name");
  const logos = new Map(); // file name -> {type, body}
  const load = async (v, given) => {
    const name = basename(given);
    const type = LOGO_TYPES[extname(name).toLowerCase()];
    if (!type) throw new Error(`the logo for "${v.name}" must be an SVG, PNG or WebP`);
    const body = await readFile(join(dirname(file), "logos", name));
    logos.set(name, { type, body });
    return { name, aspect: Math.round(aspectOf(name, body) * 100) / 100 };
  };
  for (const v of [main, ...venues, ...imax]) {
    if (!v.logo) continue;
    ({ name: v.logo, aspect: v.aspect } = await load(v, v.logo));
    if (v.pin) v.pin = await load(v, v.pin);
  }
  // The map behind the pins, made by scripts/make-map.mjs. Optional, and private like the rest.
  const map = await readFile(join(dirname(file), "map.json")).catch((err) => {
    if (err.code === "ENOENT") return null;
    throw err;
  });
  return { main, venues, imax, logos, map };
}

/**
 * One class per logo. --w and --h give every logo the same area whatever its shape, so a
 * long wordmark and a square badge look equally important. --pw and --ph fit it in a round
 * map pin, where a wordmark too long to read shows only its first letter (`initial` of its width)
 * or a drawing of its own (`pin`).
 * With `colours` it keeps its own, on a tile of its own ground so it reads in every theme.
 */
export function logoCss(cinemas) {
  const fitPin = (aspect) => [Math.min(32, 20 * aspect), Math.min(32 / aspect, 20)];
  return cinemas.filter((c) => c.logo).map((c) => {
    const w = Math.sqrt(c.aspect);
    const pin = c.initial ? [18 * c.aspect * c.initial, 18] : fitPin(c.pin?.aspect ?? c.aspect);
    return `.cin-${c.id}{--logo:url("/logos/${encodeURIComponent(c.logo)}");--w:${w.toFixed(3)};--h:${(1 / w).toFixed(3)};--pw:${pin[0].toFixed(1)}px;--ph:${pin[1].toFixed(1)}px${c.colours ? `;${c.colours[1] ? `--ink:${c.colours[0]}` : "--fill:var(--logo) 0 0 / 100% 100% no-repeat;--mask:none;--ink:#808080"};--ground:${c.colours.at(-1)};--pad:9px;--edge:rgb(128 128 128 / 30%)` : ""}}\n${c.pin ? `.badge .cin-${c.id}{--logo:url("/logos/${encodeURIComponent(c.pin.name)}")}\n` : ""}`;
  }).join("");
}

// ---------- dates ----------

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "Tue", 11, "May" -> the first such date from yesterday on. The weekday settles the year. */
export function dateFor(weekday, day, month, today) {
  const wd = DAYS.indexOf(weekday.slice(0, 3).toLowerCase());
  const m = MONTHS.indexOf(month.slice(0, 3).toLowerCase());
  if (wd < 0 || m < 0) return null;
  const from = Date.parse(today) - 864e5;
  for (let y = Number(today.slice(0, 4)); y <= Number(today.slice(0, 4)) + 2; y++) {
    const t = Date.UTC(y, m, Number(day));
    const d = new Date(t);
    if (d.getUTCMonth() === m && d.getUTCDay() === wd && t >= from) return d.toISOString().slice(0, 10);
  }
  return null;
}
const nextDay = (iso) => new Date(Date.parse(iso) + 864e5).toISOString().slice(0, 10);

const londonParts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hourCycle: "h23" });
/** A London wall-clock time ("2027-05-05T19:00") with its offset, so it reads the same anywhere. */
export function londonTime(local) {
  const base = local.slice(0, 16);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(base)) return null; // Date.parse is too forgiving
  const utc = Date.parse(`${base}:00Z`);
  if (!Number.isFinite(utc)) return null;
  // Read as summer time, it must show the same hour: 01:30 doesn't when the clocks have just skipped it.
  const isSummer = (/** @type {number} */ t) => Number(londonParts.format(t)) !== new Date(t).getUTCHours();
  const summer = isSummer(utc) && isSummer(utc - 36e5);
  return `${base}:00${summer ? "+01:00" : "+00:00"}`;
}

// ---------- reading each kind of site ----------
// Every parser returns [{title, url, certificate, runtime, synopsis, showings}], where a showing
// is {ref, startsAt, screen, format, kinds, features, soldOut, bookUrl, pct?}. `ref` is the
// cinema's own id for it. pct is how full it is, null when the cinema doesn't say. A film may
// also have a `poster`, or a wide `still` where the cinema has no posters.

/** @type {[RegExp, string][]} */
const BOX_FORMATS = [
  [/imax/i, "IMAX"], [/dolbycinema/i, "Dolby Cinema"], [/infinityvision/i, "Infinity Vision"], [/screenx/i, "ScreenX"],
  [/4dx/i, "4DX"], [/xplus/i, "XPlus"], [/laser/i, "Laser"],
];
const BOX_KINDS = [[/\.3d$/i, "3D"], [/babyclub/i, "Baby club"], [/kidsfriendly/i, "Kids"], [/silverscreen/i, "Silver screen"], [/sensoryfriendly/i, "Relaxed"]];
const BOX_FEATURES = [[/\.(?:subtitled|closedcaption|opencaption)$/i, "subtitled"], [/audiodescription/i, "audio-described"]];

export function parseBoxoffice(schedule, movies) {
  const byId = new Map(movies.map((m) => [String(m.id), m]));
  return Object.entries(schedule ?? {}).flatMap(([id, days]) => {
    const movie = byId.get(id);
    if (!movie?.title) return [];
    const showings = Object.values(days).flat().flatMap((s) => {
      const bookUrl = s.data?.ticketing?.flatMap((t) => t.urls ?? []).find(isHttp);
      const startsAt = typeof s.startsAt === "string" ? londonTime(s.startsAt) : null;
      if (!bookUrl || !startsAt) return [];
      const has = (re) => (s.tags ?? []).some((t) => re.test(t));
      const rate = Number.isFinite(s.occupancy?.rate) ? Math.min(100, Math.max(0, Math.round(s.occupancy.rate))) : null;
      return [{
        ref: bookUrl.match(/\/(\d+-\d+)\/seats/)?.[1] ?? bookUrl.replace(/[?#].*$/, "").split("/").filter(Boolean).at(-1),
        startsAt, screen: s.screen?.name ? `Screen ${s.screen.name}`.replace(/^Screen Screen/i, "Screen") : null,
        format: BOX_FORMATS.find(([re]) => has(re))?.[1] ?? "Standard",
        kinds: BOX_KINDS.filter(([re]) => has(re)).map(([, k]) => k),
        features: BOX_FEATURES.filter(([re]) => has(re)).map(([, k]) => k),
        soldOut: rate === 100, bookUrl, pct: rate,
      }];
    });
    return showings.length ? [{
      title: plain(movie.title), url: null, certificate: movie.certificate || null,
      runtime: movie.runtime ? Math.round(movie.runtime / 60) : null, // the feed gives seconds
      synopsis: movie.synopsis ? plain(movie.synopsis) : "", poster: picture(movie.poster), showings,
    }] : [];
  });
}

const film = (films, title, extra) => {
  if (!films.has(title)) films.set(title, { title, url: null, certificate: null, runtime: null, synopsis: "", ...extra, showings: [] });
  return films.get(title);
};

// One left-to-right pass: a date heading, a film's picture and link, then its booking buttons and, after
// each button, the id its seat count goes by. Every repeated class stops at the next < or {.
const SPEKTRIX = /<div id="(today|tomorrow|[a-z]{3}-\d{1,2}-[a-z]{3})"|<a\b[^<>]*href="([^"<>]+)"[^<>]*>\s*[^<\s]|dispatch\('booking',\s*\{([^{}]*)\}\)">\s*(\d{1,2}:\d\d)|availabilityBadge\('(\w+)'\)|<img\b[^<>]*?\ssrc="(https:[^"<>]+)"/g;
export function parseSpektrix(html, { url, today }) {
  const films = new Map();
  let date = null;
  let link = null;
  /** @type {Record<string, any>|null} */
  let last = null;
  let image = null;
  let still = null;
  for (const [, heading, href, booking, time, badge, src] of html.matchAll(SPEKTRIX)) {
    if (heading) {
      date = heading === "today" ? today : heading === "tomorrow" ? nextDay(today) : dateFor(.../** @type {[string,string,string]} */ (heading.split("-")), today);
    } else if (href) {
      if (href.startsWith("#")) continue;
      link = href;
      still = image && picture(plain(image));
      image = null;
    } else if (src) {
      image = src;
    } else if (booking) {
      last = null;
      const ref = booking.match(/instanceID:\s*(\d+)/)?.[1];
      const name = booking.match(/event:\s*'((?:[^'\\]|\\.)*)'/)?.[1];
      const startsAt = date && londonTime(`${date}T${time.padStart(5, "0")}`);
      if (!ref || !name || !startsAt) continue;
      const title = plain(plain(name.replace(/\\u0026/g, "&").replace(/\\(.)/g, "$1"))); // encoded twice
      if (!title) continue;
      const page = link && new URL(link, url);
      if (page) page.hash = ref; // the site opens that showing's booking panel from the hash
      const cert = booking.match(/certificate:\s*'([^'\\]*)'/)?.[1];
      last = { ref, startsAt, screen: null, format: "Standard", kinds: [], features: [], soldOut: false, bookUrl: (page ?? new URL(url)).href, pct: null };
      film(films, title, { url: page ? page.href.replace(/#.*$/, "") : null, certificate: cert || null, still }).showings.push(last);
    } else if (badge && last && badge.startsWith(last.ref)) last.seatRef = badge;
  }
  return [...films.values()];
}

const JACRO = /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*\s(\d{1,2})<sup>[a-z]{2}<\/sup>\s([A-Z][a-z]{2})|\b(Today|Tomorrow)\b[^<>]{0,20}:|<a class="perfbtn[^"<>]*"[^<>]*href="([^"<>]+)"[^<>]*>\s*(\d{1,2}:\d\d)|<span class="perfbtn[^"<>]*soldout[^"<>]*">\s*(\d{1,2}:\d\d)/g;
const POSTER_LINK = /<a\b[^<>]*href="([^"<>]+)"[^<>]*>\s*<img\b[^<>]*?\ssrc="(https:[^"<>]+)"/g;
export function parseJacro(html, { url, today }) {
  const films = new Map();
  const posters = new Map([...html.matchAll(POSTER_LINK)].map(([, href, src]) => [href, src])); // each links to its film
  for (const block of html.split(/<h3\b/i).slice(1)) {
    const head = block.match(/^[^<>]*>\s*<a\b[^<>]*href="([^"<>]+)"[^<>]*>([^<]+)/i);
    const title = head && plain(head[2]);
    if (!title) continue;
    const showings = [];
    let date = null;
    for (const [, wd, day, month, near, href, time, soldTime] of block.matchAll(JACRO)) {
      if (wd) date = dateFor(wd, day, month, today);
      else if (near) date = near === "Today" ? today : nextDay(today);
      else if (date) {
        const at = (time ?? soldTime).padStart(5, "0");
        const bookUrl = href ? new URL(plain(href), url).href : null;
        showings.push({
          ref: href?.match(/(\d+)\/?$/)?.[1] ?? `${slug(title)}-${date}-${at.replace(":", "")}`,
          startsAt: londonTime(`${date}T${at}`), screen: null, format: "Standard", kinds: [], features: [], soldOut: !href, bookUrl, pct: null,
        });
      }
    }
    if (!showings.length) continue;
    const entry = film(films, title, {
      url: new URL(plain(head[1]), url).href,
      certificate: plain(block.match(/class="certificate">([^<]{1,12})</)?.[1] ?? "") || null,
      runtime: Number(block.match(/(\d{2,3}) mins\b/)?.[1]) || null,
      synopsis: plain(block.match(/<\/h3>\s*<p>([^<]*)/)?.[1] ?? "").replace(/\s*\.{3}$/, "…"),
      poster: picture(plain(posters.get(head[1]) ?? "")),
    });
    for (const s of showings) if (!entry.showings.some((x) => x.ref === s.ref)) entry.showings.push(s);
  }
  return [...films.values()];
}

const GLITTER_KINDS = [[/^relaxed/i, "Relaxed"], [/^silver screen/i, "Silver screen"], [/^baby/i, "Baby club"], [/^toddler/i, "Toddler club"]];
const GLITTER_FEATURES = [[/^(?:captioned|subtitled)/i, "subtitled"], [/^audio descri/i, "audio-described"]];
/** The file is a script that sets one variable to JSON. Times are "1550", and past showings have no id. */
export function parseGlitterfish(script, { url }) {
  const { Schedule } = JSON.parse(script.slice(script.indexOf("{"), script.lastIndexOf("}") + 1));
  return Schedule.flatMap((f) => {
    const title = plain(f.Title ?? "");
    const page = new URL(f.Url || "/", url);
    if (!title || page.origin !== new URL(url).origin) return [];
    const showings = (f.Dates ?? []).flatMap((d) => (d.Sessions ?? []).flatMap((s) => {
      const [, hour, minute] = /^(\d\d)(\d\d)$/.exec(s.Sort) ?? [];
      const [, y, m, day] = /^(\d{4})(\d\d)(\d\d)$/.exec(d.Key) ?? [];
      if (!/^\d+$/.test(s.BOID ?? "") || !hour || !y) return [];
      const late = Number(hour) >= 24; // "2430" is half past midnight, listed under the evening before
      const date = `${y}-${m}-${day}`;
      const startsAt = londonTime(`${late ? nextDay(date) : date}T${late ? String(/** @type {any} */ (hour) - 24).padStart(2, "0") : hour}:${minute}`);
      if (!startsAt) return [];
      const tagged = (list) => list.filter(([re]) => (s.Collections ?? []).some((c) => re.test(c.Title))).map(([, name]) => name);
      return [{
        ref: s.BOID, startsAt, screen: null, format: BOX_FORMATS.find(([re]) => re.test(s.FormatDisplay ?? ""))?.[1] ?? "Standard",
        kinds: [...(/3d/i.test(s.FormatDisplay ?? "") ? ["3D"] : []), ...tagged(GLITTER_KINDS)], features: tagged(GLITTER_FEATURES),
        // The site opens that showing's seat plan from the hash.
        soldOut: s.CssClass === "availRed", bookUrl: isHttp(s.Url) ? s.Url : `${page.href}#!book/cinema/${s.BOID}`, pct: null,
      }];
    }));
    const [, h, min] = /^(?:(\d+)h)?\s*(?:(\d+)m)?$/.exec(f.Runtime ?? "") ?? [];
    return showings.length ? [{
      title, url: page.href, certificate: f.Cert || null, runtime: Number(h ?? 0) * 60 + Number(min ?? 0) || null, synopsis: "",
      event: f.ProgrammeType > 1, showings, // 1 is a film, the rest are broadcasts and other events
    }] : [];
  });
}

// ---------- one film, however each cinema writes it ----------

// Broadcasts keep who is behind them, so one company's Tosca is never another's.
/** @type {[RegExp, string][]} */
const BRANDS = [
  [/^(?:national theatre live|nt live)\s*[:\-–]?\s*/i, "nt live"],
  [/^(?:royal ballet (?:and|&) opera|the royal (?:ballet|opera)|royal (?:ballet|opera)|rbo)(?:\s+(?:cinema season|live|encore))?(?:\s+\d{4}[-/]\d{2,4})?\s*[:\-–]?\s*/i, "rbo"],
  [/^(?:the )?met(?:ropolitan)? opera(?:\s*:?\s*(?:live in hd))?(?:\s+\d{4}[-/]\d{2,4})?\s*[:\-–]?\s*/i, "met opera"],
  [/^exhibition (?:on screen|online)\s*[:\-–]?\s*/i, "exhibition"],
];
const EVENT = /^(?:andré rieu|bolshoi|.*\bin concert\b)|\b(?:live viewing|maastricht concert|world tour)\b/i;
// Club and preview screenings are showings of the film, not films of their own.
/** @type {[RegExp, (m: RegExpMatchArray) => string][]} */
const CLUBS = [
  [/^(toddler club|baby club|kids'? club|silver screen|parent (?:and|&) baby)\s*:\s*/i, (m) => m[1][0].toUpperCase() + m[1].slice(1).toLowerCase()],
  [/^members['’]? ?previews?\s*:\s*/i, () => "Members’ preview"],
  [/^throwback\s*:\s*/i, () => "Throwback"],
  [/\s+pyjama party$/i, () => "Pyjama party"],
  [/\s*[-–:]\s*(?:sensory friendly|relaxed|autism friendly)(?: screenings?)?$/i, () => "Relaxed"],
];

/** "Toddler Club: Big Film (80th Anniversary)" -> {title, kind: "Toddler club", key: "big film", event} */
export function readTitle(raw) {
  let title = raw.trim().replace(/(\blive) viewing$/i, "$1");
  let kind = null;
  for (const [re, label] of CLUBS) {
    const m = title.match(re);
    if (!m) continue;
    kind = label(m);
    title = title.replace(re, "").trim();
  }
  let core = baseTitle(title).replace(/\s*\((?:(?:19|20)\d\d|\d+(?:st|nd|rd|th) anniversary[^)]*|(?:4k|new)?[^()]*(?:restor|remaster|re-?release)[^)]*)\)/gi, "").trim() || title;
  let brand = "";
  for (const [re, name] of BRANDS) {
    if (!re.test(core)) continue;
    brand = name;
    core = core.replace(re, "").trim() || core;
    break;
  }
  return { title: brand ? title : core, kind, key: `${brand} ${titleKey(core)}`.trim(), event: Boolean(brand) || EVENT.test(raw) };
}

const runtimeClash = (a, b) => Boolean(a && b && Math.abs(a - b) > RUNTIME_GUARD_MIN);
// "Film + Live Show" runs longer than another cinema's plain "Film", and is still that film.
const withExtras = (a, b) => /\s\+\s/.test(a.title) && a.runtime > b.runtime;
const sameLength = (a, b) => !runtimeClash(a.runtime, b.runtime) || withExtras(a, b) || withExtras(b, a);

/**
 * Puts every cinema's programme together. Each ODEON film takes the matching showings
 * elsewhere; what's left becomes films of their own, one each however many cinemas have them.
 * @param {any[]} local  ODEON's films
 * @param {{id: string, films: any[]}[]} programmes
 * @param {{now?: number, about?: Map<string, any>, isEvent?: (title: string) => boolean}} [o]
 *   about: what TMDB knows of the films ODEON doesn't have, by key
 */
export function mergeProgrammes(local, programmes, { now = Date.now(), about = new Map(), isEvent = () => false } = {}) {
  const byKey = new Map();
  for (const f of local) {
    const { key } = readTitle(f.title);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(f);
  }
  const byTmdb = new Map(local.filter((f) => f.tmdbId).map((f) => [f.tmdbId, f]));
  /** @type {Map<string, any[]>} film key -> showings elsewhere, soonest first */
  const showings = new Map();
  const elsewhere = new Map();
  const elsewhereByKey = new Map();
  const sameElsewhere = (key) => elsewhereByKey.get(key) ?? elsewhereByKey.set(key, []).get(key);
  for (const { id: venue, films } of programmes) {
    for (const entry of films) {
      const { title, kind, key, event } = readTitle(entry.title);
      if (!key) continue;
      const coming = entry.showings.filter((s) => Date.parse(s.startsAt) > now);
      if (!coming.length) continue;
      const fits = (f) => event || sameLength(f, entry);
      const same = byKey.get(key) ?? [];
      // The plain listing first, not an "Early Access" or subtitled copy of it.
      let home = same.find((f) => f.key === filmKey(title) && fits(f)) ?? same.find(fits);
      let id = home?.key;
      if (!home) {
        const named = sameElsewhere(key);
        home = named.find(fits);
        id = home?.key ?? filmKey(title) + (same.length + named.length ? ` #${same.length + named.length + 1}` : ""); // a remake, say
        const info = about.get(id);
        if (!home && info?.tmdbId && byTmdb.has(info.tmdbId) && fits(byTmdb.get(info.tmdbId))) {
          home = byTmdb.get(info.tmdbId); // ODEON or another cinema has it under another name
          id = home.key;
        }
      }
      if (!home) {
        home = {
          key: id, title, releaseDate: null, runtime: null, certificate: null, certIcon: null, synopsis: "",
          poster: null, trailer: null, url: null, event: event || isEvent(entry.title), reRelease: false, originalYear: null,
          elsewhere: true, ...known(about.get(id)),
        };
        elsewhere.set(id, home);
        sameElsewhere(key).push(home);
        if (home.tmdbId && !byTmdb.has(home.tmdbId)) byTmdb.set(home.tmdbId, home);
      }
      if (home.elsewhere) {
        for (const k of ["runtime", "certificate", "url", "listedId"]) home[k] ??= entry[k];
        home.art ??= entry.poster;
        home.still ??= entry.still;
        if (!home.event && entry.event) home.event = true;
        if ((entry.synopsis?.length ?? 0) > home.synopsis.length) home.synopsis = entry.synopsis;
      }
      if (!showings.has(id)) showings.set(id, []);
      showings.get(id).push(...coming.map((s) => ({ ...s, kinds: kind && !s.kinds.includes(kind) ? [kind, ...s.kinds] : s.kinds, id: `${venue}:${s.ref}`, venue })));
    }
  }
  for (const list of showings.values()) list.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  for (const [key, { still, ...f }] of elsewhere) {
    f.releaseDate = showings.get(key)[0].startsAt.slice(0, 10); // no UK release here: its first showing
    f.art ??= still;
    elsewhere.set(key, f);
  }
  return { elsewhere: [...elsewhere.values()], showings };
}
const known = (info) => (info ? { reRelease: info.reRelease, originalYear: info.originalYear, tmdbPoster: info.tmdbPoster, tmdbId: info.tmdbId, language: info.language } : {});

const dayOf = (startsAt) => businessDate(Date.parse(startsAt));

/** {cinema id: [first date, last date]} for one film, ODEON's own dates included. */
export function whereShowing(dates, showings) {
  const at = {};
  if (dates?.length) at[MAIN] = [dates[0], dates.at(-1)];
  for (const s of showings ?? []) {
    const day = dayOf(s.startsAt);
    at[s.venue] ??= [day, day];
    if (day < at[s.venue][0]) at[s.venue][0] = day;
    if (day > at[s.venue][1]) at[s.venue][1] = day;
  }
  return at;
}

/** A showing elsewhere, in the page's shape. */
function forPage({ pct, left, ref, seatRef, ...s }) {
  // `seat` is null where the cinema doesn't say, and has no count where it only gives a level.
  return { ...s, endsAt: null, seat: pct == null ? null : { pct, ...(left != null && { available: left }) } };
}

/**
 * One cinema's programme from what's in memory: the days it has films, and which.
 * `showings` is what mergeProgrammes returns, or for ODEON its film key -> dates.
 * @returns {{date: string, films: string[]}[]}
 */
export function programmeDays(showings, venue, today = businessDate()) {
  const days = new Map();
  for (const [key, list] of showings) {
    for (const item of list) {
      const date = typeof item === "string" ? item : item.venue === venue ? dayOf(item.startsAt) : null;
      if (!date || date < today) continue;
      if (!days.has(date)) days.set(date, new Set());
      days.get(date).add(key);
    }
  }
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, films]) => ({ date, films: [...films] }));
}

/** One cinema's films and times on one day. */
export function programmeOn(showings, venue, date) {
  const films = [];
  for (const [key, list] of showings) {
    const showtimes = list.filter((s) => s.venue === venue && dayOf(s.startsAt) === date).map(forPage);
    if (showtimes.length) films.push({ key, showtimes });
  }
  return films;
}

/** Adds other cinemas' showings to ODEON's days for one film. */
export function mergeDays(days, showings) {
  const out = new Map(days.map((d) => [d.date, { date: d.date, showtimes: d.showtimes.map((s) => ({ ...s, venue: MAIN })) }]));
  for (const s of showings) {
    const date = dayOf(s.startsAt);
    if (!out.has(date)) out.set(date, { date, showtimes: [] });
    out.get(date).showtimes.push(forPage(s));
  }
  for (const d of out.values()) d.showtimes.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  return [...out.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// ---------- keeping them up to date ----------

async function getText(url, headers) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`HTTP ${res.status}`);
  }
  return readCapped(res, MAX_BYTES);
}
const getJson = async (url, headers) => JSON.parse(await getText(url, headers));

const PICTURE_BYTES = 2 * 1024 * 1024;
const MAX_PICTURES = 40; // held in memory
const pictureId = (url) => createHash("sha1").update(url).digest("hex").slice(0, 20);
/** What the file really is, whatever its server calls it. */
function pictureType(b) {
  if (b.readUIntBE(0, 3) === 0xffd8ff) return "image/jpeg";
  if (b.toString("latin1", 1, 4) === "PNG") return "image/png";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  throw new Error("not a picture");
}
async function readPicture(url) {
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`HTTP ${res.status}`);
  }
  const body = await readBytes(res, PICTURE_BYTES);
  if (body.length < 12) throw new Error("not a picture");
  return { type: pictureType(body), body };
}

const MOVIE_BATCH = 50; // as many as the platform's own pages ask for at once
async function readBoxoffice(venue, memory) {
  const from = londonDate();
  const query = new URLSearchParams({
    from: `${from}T03:00:00`, to: `${Number(from.slice(0, 4)) + 1}${from.slice(4)}T03:00:00`,
    theaters: JSON.stringify({ id: venue.site, timeZone: "Europe/London" }),
  });
  const api = new URL("/api/gatsby-source-boxofficeapi/", venue.url);
  const schedule = (await getJson(new URL(`schedule?${query}`, api)))[venue.site]?.schedule ?? {};
  // Film details rarely change, so only films not seen before are asked for.
  const movies = (memory.movies ??= new Map());
  const ids = Object.keys(schedule);
  const missing = ids.filter((id) => !movies.has(id));
  for (let i = 0; i < missing.length; i += MOVIE_BATCH) {
    const params = new URLSearchParams(/** @type {[string, string][]} */ ([["basic", "false"], ["castingLimit", "3"], ...missing.slice(i, i + MOVIE_BATCH).map((id) => ["ids", id])]));
    for (const m of await getJson(new URL(`movies?${params}`, api))) {
      movies.set(String(m.id), { id: m.id, title: m.title, certificate: m.certificate, runtime: m.runtime, synopsis: m.synopsis, poster: m.poster });
    }
  }
  for (const id of movies.keys()) if (!ids.includes(id)) movies.delete(id);
  return parseBoxoffice(schedule, [...movies.values()]);
}

// The listings service's free plan allows 200 requests in any 7 days and one a second. It
// reads the cinemas once a day itself, so two reads a day miss nothing; a longer programme
// takes more pages and is read less often, to stay under WEEKLY. Several cinemas are read
// once a day at most, and share the week between them.
const LISTINGS = "https://api.showtimes-api.com/v5/";
const WEEKLY = 180;
const PAGE_GAP = 1_100;
const MAX_PAGES = 40;
const WEEK = 7 * 24 * HOUR;
/**
 * How long to leave between reads of each cinema, from how many requests a read takes.
 * Short programmes take what they need; the long ones split what's left evenly.
 * @param {number[]} requests
 */
export function listingsEvery(requests) {
  const least = (requests.length > 1 ? 24 : 12) * HOUR;
  const every = requests.map(() => least);
  let left = WEEKLY;
  let sharing = requests.length;
  for (const i of requests.map((_, n) => n).sort((a, b) => requests[a] - requests[b])) {
    const spend = Math.min((requests[i] * WEEK) / least, left / sharing--);
    if (requests[i]) every[i] = (requests[i] * WEEK) / spend;
    left -= spend;
  }
  return every;
}

/** The listings service's films and showings for one cinema, as the other readers give them. */
export function parseListings(films, showtimes) {
  const byId = new Map(films.map((f) => [f.id, f]));
  const out = new Map();
  for (const s of showtimes) {
    const billed = (s.film_ids ?? []).map((id) => byId.get(id)).filter(Boolean);
    if (!billed.length || !isHttp(s.booking_link) || !Number.isFinite(Date.parse(s.starts_at))) continue;
    const key = billed.map((f) => f.id).join("+");
    if (!out.has(key)) out.set(key, {
      title: billed.map((f) => plain(f.title)).join(" & "), url: null, certificate: null,
      runtime: billed.reduce((sum, f) => sum + (f.runtime ?? 0), 0) || null, synopsis: "",
      listedId: (billed.length === 1 && billed[0].tmdb_id) || null, showings: [],
    });
    const room = s.auditorium ? String(s.auditorium) : null;
    out.get(key).showings.push({
      ref: String(s.id), startsAt: s.starts_at, screen: /^\d+$/.test(room ?? "") ? `Screen ${room}` : room,
      // The free plan leaves formats out, but a screen is often named after its own.
      format: BOX_FORMATS.find(([re]) => re.test(room ?? ""))?.[1] ?? "Standard", kinds: [],
      // English subtitles on an English film are there for access, not translation.
      features: s.audio_languages?.includes("eng") && s.subtitle_languages?.includes("eng") ? ["subtitled"] : [],
      soldOut: s.sold_out === true, bookUrl: s.booking_link, pct: null,
    });
  }
  return [...out.values()];
}

async function readListings(venue, memory, { token, gap = PAGE_GAP }) {
  if (!token) throw new Error("SHOWTIMES_API_TOKEN isn't set");
  let requests = 0;
  const all = async (path) => {
    const items = [];
    let cursor = null;
    do {
      if (requests >= MAX_PAGES) throw new Error("the programme is too long to read");
      if (requests++) await new Promise((r) => setTimeout(r, gap));
      memory.requests = Math.max(memory.requests ?? 0, requests); // a read cut short took fewer than the next will
      const query = new URLSearchParams({ cinema_id: venue.site, per_page: "50", ...(cursor && { cursor }) });
      const page = await getJson(new URL(`${path}?${query}`, LISTINGS), { authorization: `Bearer ${token}` });
      items.push(...page.data);
      cursor = page.meta?.next_cursor;
    } while (cursor);
    return items;
  };
  const films = await all("films");
  const showtimes = await all("showtimes");
  memory.requests = requests;
  return parseListings(films, venue.screen ? showtimes.filter((s) => venue.screen.test(s.auditorium ?? "")) : showtimes);
}

const READERS = {
  showtimes: readListings,
  boxoffice: readBoxoffice,
  spektrix: async (venue) => parseSpektrix(await getText(venue.url), { url: venue.url, today: londonDate() }),
  jacro: async (venue) => parseJacro(await getText(venue.url), { url: venue.url, today: londonDate() }),
  glitterfish: async (venue) => parseGlitterfish(await getText(new URL("/resource/services/miniguide/data.ashx", venue.url)), { url: venue.url }),
};

const SEAT_BATCH = 50;
/** Seats left for Spektrix showings, asked for in batches and kept briefly. */
async function readSpektrixSeats(venue, showings, memory) {
  const cache = (memory.seats ??= new Map());
  const now = Date.now();
  for (const [ref, hit] of cache) if (now - hit.at > SEATS_FOR) cache.delete(ref);
  const missing = showings.filter((s) => s.seatRef && !cache.has(s.seatRef));
  for (let i = 0; i < missing.length; i += SEAT_BATCH) {
    const ids = missing.slice(i, i + SEAT_BATCH).map((s) => s.seatRef);
    const body = await getJson(new URL(`/api/instances/availability?ids=${ids.join(",")}`, venue.url));
    for (const id of ids) {
      const { capacity, seats } = body?.[id] ?? {};
      cache.set(id, { at: now, ...(capacity > 0 && seats >= 0 && { left: seats, pct: Math.min(100, Math.round(((capacity - seats) / capacity) * 100)) }) });
    }
  }
  return showings.map((s) => {
    const hit = cache.get(s.seatRef);
    return hit?.pct == null ? s : { ...s, pct: hit.pct, left: hit.left, soldOut: hit.left === 0 };
  });
}

/**
 * The other cinemas' programmes, kept in memory. What the listings service said is also
 * kept in `cacheFile`, so a restart doesn't spend its allowance.
 * @param {NonNullable<Awaited<ReturnType<typeof loadVenues>>>} config
 * @param {{log?: (message: string) => void, isEvent?: (title: string) => boolean, token?: string, cacheFile?: string, gap?: number}} [o]
 *   token: for showtimes-api.com
 */
export function createVenues({ main, venues, imax = [], logos, map = null }, { log = console.log, isEvent, token, cacheFile, gap } = {}) {
  const about = new Map(); // film key -> what TMDB says, for films ODEON doesn't have
  const aboutFar = new Map(); // the same for everything at the IMAX 70mm cinemas
  const source = (venue) => ({ venue, films: [], checkedAt: 0, next: 0, stale: false, pending: null, memory: {} });
  const near = venues.map(source);
  const far = imax.map(source);
  const sources = [...near, ...far];

  const metered = (source) => source.venue.type === "showtimes";
  const sharers = sources.filter(metered);
  // Worked out afresh each time: another cinema's first read changes everyone's share.
  const listingEvery = (source) => listingsEvery(sharers.map((s) => s.memory.requests ?? 0))[sharers.indexOf(source)];
  const dueAt = (source) => (metered(source) && source.checkedAt && !source.stale ? source.checkedAt + listingEvery(source) : source.next);
  // The listings service takes one request a second, so its cinemas are read one after another.
  let line = Promise.resolve();
  const inLine = (job) => {
    const turn = line.then(job);
    line = turn.catch(() => {}).then(() => new Promise((r) => setTimeout(r, gap ?? PAGE_GAP)));
    return turn;
  };
  const prepare = (venue, films) => films
    .filter((f) => !venue.exclude.some((re) => re.test(f.title)))
    .map((f) => ({ ...f, event: Boolean(f.event) || venue.events.some((re) => re.test(f.title)) }));

  let restored = false;
  /** Puts back what the last run read from the listings service. Returns the sources it filled. */
  async function restore() {
    if (restored || !cacheFile) return [];
    restored = true;
    const saved = await readJson(cacheFile, {}, log).catch((err) => { log(`other cinemas' saved copy: ${err.message}`); return {}; });
    return sources.filter((source) => {
      const hit = metered(source) && saved[source.venue.id];
      if (!hit || hit.site !== source.venue.site || !Array.isArray(hit.films) || !(hit.at <= Date.now())) return false;
      Object.assign(source, { raw: hit.films, films: prepare(source.venue, hit.films), checkedAt: hit.at });
      source.memory.requests = hit.requests;
      return true;
    });
  }
  const save = () => writeJson(cacheFile, Object.fromEntries(sources.filter((s) => metered(s) && s.raw)
    .map((s) => [s.venue.id, { site: s.venue.site, at: s.checkedAt, requests: s.memory.requests, films: s.raw }])));

  function read(source) {
    return (source.pending ??= (async () => {
      const { venue } = source;
      try {
        const readIt = () => READERS[venue.type](venue, source.memory, { token, gap });
        const raw = await (metered(source) ? inLine(readIt) : readIt());
        const films = prepare(venue, raw);
        if (!films.length && !venue.screen) throw new Error("no showings found");
        Object.assign(source, { films, checkedAt: Date.now(), next: Date.now() + READ_EVERY, stale: false });
        if (metered(source) && cacheFile) {
          source.raw = raw;
          await save().catch((err) => log(`other cinemas' saved copy: ${err.message}`));
        }
      } catch (err) {
        log(`${venue.name}: couldn't read the programme: ${err.message}`);
        source.next = Date.now() + (metered(source) ? Math.max(6 * HOUR, listingEvery(source) / 2) : RETRY_AFTER);
        source.stale = true;
        // A long programme can be days old when its turn comes, so it's kept through a few failed tries.
        if (Date.now() - source.checkedAt > (metered(source) ? Math.max(3 * KEEP_FOR, 2 * listingEvery(source)) : KEEP_FOR)) source.films = [];
      } finally {
        source.pending = null;
      }
    })());
  }

  const combine = (local, known) => mergeProgrammes(local, near.map((s) => ({ id: s.venue.id, films: s.films })), { about: known, isEvent });
  // The IMAX 70mm cinemas' programmes, joined to each other but to nothing else.
  const beyond = (known) => mergeProgrammes([], far.map((s) => ({ id: s.venue.id, films: s.films })), { about: known, isEvent });

  // A film neither ODEON nor TMDB has a poster for uses the cinema's own. The page asks this
  // server for it, so only addresses found in a programme are ever fetched, each once.
  const pictures = new Map(); // id -> its address
  const held = new Map(); // id -> {until, read}, least recently used first
  function merge(local) {
    const merged = combine(local, about);
    for (const f of merged.elsewhere) {
      const from = f.tmdbPoster ? null : f.art;
      delete f.art;
      if (!from) continue;
      const id = pictureId(from);
      pictures.delete(id);
      pictures.set(id, from);
      if (pictures.size > 500) pictures.delete(pictures.keys().next().value);
      f.art = `/art/${id}`;
    }
    return merged;
  }
  /** One of those pictures as {type, body}, or null. */
  async function art(id) {
    const url = pictures.get(id);
    if (!url) return null;
    let hit = held.get(id);
    if (!hit || Date.now() > hit.until) {
      hit = { until: Infinity, read: null };
      hit.read = readPicture(url).catch((err) => {
        log(`a cinema's poster couldn't be read: ${err.message}`);
        hit.until = Date.now() + RETRY_AFTER;
        return null;
      });
    }
    held.delete(id);
    held.set(id, hit);
    if (held.size > MAX_PICTURES) held.delete(held.keys().next().value);
    return hit.read;
  }

  return {
    several: near.length > 0,
    logos,
    map,
    merge,
    art,
    /** For the page: every cinema in order, ODEON first. */
    list: (cinema) => [
      { ...main, full: cinema },
      ...near.map(({ venue: { id, name, short, logo, wordmark, initial, colours, pin, aspect, url, at }, checkedAt, stale, films }) =>
        ({ id, name, short, logo, wordmark, ...(initial && { initial }), ...(colours && { colours }), ...(pin && { pin }), aspect, url, at, checkedAt: checkedAt || null, ...(stale && { stale }), ...(stale && !films.length && { missing: true }) })),
    ],
    /** The cinemas with IMAX 70mm, which are kept apart from the others. */
    imax: far.map((s) => s.venue),
    /**
     * Everything on there, soonest first: each film with its showings by cinema. A film goes
     * by the key it has elsewhere, or by its TMDB id, as a star does, where only they have it.
     * @param {any[]} films  the ones listed elsewhere
     * @param {any[]} [starred]  starred films that aren't listed anywhere
     */
    imaxProgramme(films, starred = []) {
      const { elsewhere, showings } = beyond(aboutFar);
      const rows = new Map(); // a row for each film, even if its cinemas disagree about its length
      for (const f of elsewhere) {
        const { key } = readTitle(f.title);
        const named = (list) => list.filter((g) => readTitle(g.title).key === key);
        const sameId = (list) => (f.tmdbId ? list.filter((g) => g.tmdbId === f.tmdbId) : []);
        // ODEON may list a film twice, "Film" and "Film (IMAX)": the plain one, whatever the order.
        const apart = (g) => (g.key === filmKey(f.title) ? -1 : Math.abs((g.runtime || f.runtime || 0) - (f.runtime || 0)));
        const best = (list) => list.sort((a, b) => apart(a) - apart(b) || a.key.localeCompare(b.key))[0];
        const listed = best(sameId(films)) ?? best(named(films).filter((g) => sameLength(g, f)));
        const star = listed ? null : sameId(starred)[0] ?? (f.tmdbId ? null : named(starred)[0]);
        const film = listed ?? (star ? { ...f, key: star.key, tmdbId: star.tmdbId, tmdbPoster: f.tmdbPoster ?? star.tmdbPoster }
          : f.tmdbId ? { ...f, key: `tmdb:${f.tmdbId}` } : f);
        if (!rows.has(film.key)) rows.set(film.key, { film, list: [] });
        rows.get(film.key).list.push(...showings.get(f.key));
      }
      for (const { list } of rows.values()) list.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
      return [...rows.values()].sort((a, b) => Date.parse(a.list[0].startsAt) - Date.parse(b.list[0].startsAt)).map(({ film, list }) => ({
        film,
        cinemas: far.map(({ venue: { id, name, short, logo, wordmark, place, url }, checkedAt }) => ({
          id, name, short, logo, wordmark, place, url, checkedAt,
          showtimes: list.filter((s) => s.venue === id).map(({ id: ref, startsAt, soldOut, bookUrl, kinds }) => ({ id: ref, startsAt, soldOut, bookUrl, kinds })),
        })).filter((c) => c.showtimes.length),
      }));
    },
    /** Those cinemas, and when each was last read. */
    imaxCinemas: () => far.map(({ venue: { id, name, place, url }, checkedAt }) => ({ id, name, place, url, checkedAt: checkedAt || null })),
    /** Reads whichever programmes are due. Never throws. */
    refresh: async () => {
      const back = await restore();
      return [...back, ...await Promise.all(sources.filter((s) => Date.now() >= dueAt(s)).map(read))];
    },
    /** Asks TMDB about films ODEON doesn't have: posters, original years and languages. True while some may be left. */
    async identify(tmdb, local) {
      // Before anything is joined by what TMDB said last time, or the next look would forget it.
      const here = combine(local ?? [], new Map()).elsewhere.filter((f) => !f.event);
      const away = beyond(new Map()).elsewhere.filter((f) => !f.event);
      const { lookups, failed } = await tmdb.annotate([...here, ...away]);
      about.clear();
      for (const f of here) about.set(f.key, known(f));
      aboutFar.clear();
      for (const f of away) aboutFar.set(f.key, known(f));
      return lookups > 0 || Boolean(failed);
    },
    /** One film's showings elsewhere, read again first if they're getting old. */
    async showings(key, local) {
      const find = () => merge(local).showings.get(key) ?? [];
      const at = new Set(find().map((s) => s.venue));
      const old = near.filter((s) => at.has(s.venue.id) && !metered(s) && Date.now() - s.checkedAt > FRESH_FOR && (!s.stale || Date.now() >= s.next));
      if (old.length) await Promise.race([Promise.all(old.map(read)), new Promise((r) => setTimeout(r, WAIT_FOR_FRESH).unref())]);
      const list = find();
      const counted = await Promise.all(near.filter((s) => s.venue.type === "spektrix" && at.has(s.venue.id)).map(async ({ venue, memory }) => {
        const own = list.filter((s) => s.venue === venue.id);
        return readSpektrixSeats(venue, own, memory).catch((err) => {
          log(`${venue.name}: couldn't read seats: ${err.message}`);
          return own;
        });
      }));
      const byId = new Map(counted.flat().map((s) => [s.id, s]));
      return list.map((s) => byId.get(s.id) ?? s);
    },
  };
}
