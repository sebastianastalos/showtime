// Watchlist web UI: serves src/ui/ and a small JSON API.
// With a password set, only its owner sees and changes the stars, marks and settings; everyone
// else is a guest. Either way, expose it only on a private network (e.g. behind Caddy on Tailscale).

import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { brotliCompressSync, constants as zlib, gzipSync } from "node:zlib";
import { DEFAULT_SETTINGS } from "./check.mjs";
import { readJson, writeJson } from "./store.mjs";
import { MAX_SEAT_IDS } from "./showtimes.mjs";
import { businessDate, londonDate } from "./dates.mjs";
import { MARK_STATES, markMatcher, watchMatcher, withMark } from "./watchlist.mjs";
import { discover, listingId, localProfile, profile, searchFilms } from "./horizon.mjs";
import { scheduleMatcher, withSchedule } from "./sources.mjs";
import { isIndian } from "./titles.mjs";
import { programmeLookup } from "./programme.mjs";
import { createSessions } from "./session.mjs";
import { logoCss, mergeDays, programmeDays, programmeOn, whereShowing } from "./venues.mjs";

const UI = new URL("./ui/", import.meta.url);
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/booking.js": ["booking.js", "text/javascript; charset=utf-8"],
  "/map.js": ["map.js", "text/javascript; charset=utf-8"],
  "/motion.js": ["motion.js", "text/javascript; charset=utf-8"],
  "/guest.js": ["guest.js", "text/javascript; charset=utf-8"],
  "/app.css": ["app.css", "text/css; charset=utf-8"],
  "/logo.png": ["logo.png", "image/png"],
  "/icon-192.png": ["icon-192.png", "image/png"],
  "/icon-512.png": ["icon-512.png", "image/png"],
  "/apple-touch-icon.png": ["apple-touch-icon.png", "image/png"],
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json"],
  "/fonts/instrument-sans-latin.woff2": ["fonts/instrument-sans-latin.woff2", "font/woff2"],
};
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const RECENT_DAYS = 7; // a film released this recently may still arrive here
const TEST_ALERT_COOLDOWN_MS = 60_000;
const upcomingSchedule = (schedule) => {
  const today = londonDate();
  return schedule?.current.rows.filter((row) => row.date >= today) ?? [];
};
// Showtime ids the page may ask seat maps for: only ones this server listed recently.
const SHOWTIME_ID_TTL_MS = 30 * 60_000;
const COMPRESS_MIN_BYTES = 1024;
const COMPRESSIBLE = /^(?:text\/|application\/(?:json|manifest\+json)|image\/svg\+xml)/;
// Always reachable by these names, so Docker health checks and local use keep working.
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

/** "Host: name[:port]" -> {name, port}, lowercased, without a trailing dot. */
export function parseHost(value) {
  const m = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/i.exec((value ?? "").trim());
  return m ? { name: m[1].toLowerCase().replace(/\.$/, ""), port: m[2] ?? null } : null;
}

/**
 * A test for the Host header. Each allowed entry is a hostname, optionally with a port:
 * without one it matches any port. Unset or empty allows every host.
 * @param {string[]} [allowed]
 */
export function hostAllowed(allowed) {
  if (!allowed?.length) return () => true;
  const entries = [...allowed, ...LOOPBACK].map(parseHost).filter(Boolean);
  return (value) => {
    const host = parseHost(value);
    return Boolean(host && entries.some((e) => e.name === host.name && (!e.port || e.port === host.port)));
  };
}

/** Whether an Origin header names the same host (and port, where Host gives one) as Host. */
export function sameOrigin(origin, hostHeader) {
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false; // includes "null", sent by sandboxed frames and local files
  }
  const host = parseHost(hostHeader);
  if (!host || !["http:", "https:"].includes(url.protocol)) return false;
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return url.hostname.toLowerCase().replace(/\.$/, "") === host.name && (!host.port || host.port === port);
}

/**
 * /healthz: failing once no check has succeeded for `staleAfterMs`, and "starting"
 * until the first check succeeds, within that same grace period after startup.
 * @returns {[number, object]}
 */
export function healthReport({ startedAt, lastSuccessAt, staleAfterMs, now = Date.now() }) {
  const minutes = (ms) => Math.round(ms / 60_000);
  if (!lastSuccessAt) {
    if (now - startedAt < staleAfterMs) return [200, { ok: true, status: "starting" }];
    return [503, { ok: false, status: "failing", reason: `no successful check in the ${minutes(now - startedAt)} min since startup` }];
  }
  const age = now - lastSuccessAt;
  const at = new Date(lastSuccessAt).toISOString();
  if (age > staleAfterMs) return [503, { ok: false, status: "stale", reason: `last successful check was ${minutes(age)} min ago`, lastSuccessAt: at }];
  return [200, { ok: true, status: "ok", lastSuccessAt: at }];
}

/** The best encoding the client accepts: br, then gzip, else null. */
function encoding(header = "") {
  const accepted = new Map(header.split(",").map((part) => {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    const q = params.map((p) => /^\s*q=([\d.]+)\s*$/.exec(p)?.[1]).find(Boolean);
    return [name, q === undefined ? 1 : Number(q)];
  }));
  const ok = (name) => (accepted.get(name) ?? accepted.get("*") ?? 0) > 0;
  return ok("br") ? "br" : ok("gzip") ? "gzip" : null;
}

const compress = (body, coding, quality) => coding === "br"
  ? brotliCompressSync(body, { params: { [zlib.BROTLI_PARAM_QUALITY]: quality, [zlib.BROTLI_PARAM_SIZE_HINT]: body.length } })
  : gzipSync(body);
const etagOf = (body) => `W/"${createHash("sha1").update(body).digest("base64url").slice(0, 27)}"`;
const matches = (header, etag) => Boolean(header) &&
  (header.trim() === "*" || header.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag.replace(/^W\//, "")));

const CSP =
  "default-src 'self'; img-src 'self' data: https://vwc.odeon.co.uk https://image.tmdb.org; style-src 'self'; script-src 'self'; " +
  "font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * @param {object} o
 * @param {number} o.port
 * @param {string} o.settingsFile
 * @param {() => {snapshot: any, lastError: string|null, nextCheckAt: string|null}} o.status
 * @param {() => Promise<void>} o.testAlert  posts a test message to the webhook
 * @param {((filmIds: string[], dates: string[], siteIds: string[]) => Promise<any>) & {onDay: (date: string, siteIds: string[]) => Promise<Map<string, any[]>>}} o.showtimes
 * @param {(ids: string[]) => Promise<any>} o.seats  how full each showtime is
 * @param {import("./ratings.mjs").Ratings} [o.ratings]  review scores, when MDBLIST_API_KEY is set
 * @param {import("./tmdb.mjs").Tmdb} [o.tmdb]
 * @param {ReturnType<typeof import("./sources.mjs").feed>} [o.schedule]
 * @param {ReturnType<typeof import("./venues.mjs").createVenues>|null} [o.venues]  other cinemas, when CINEMAS_FILE lists any
 * @param {ReturnType<typeof import("./popularity.mjs").createPopularity>|null} [o.popularity]  TMDB's score, for the Popular button
 * @param {string[]} [o.allowedHosts]  Host names (optionally with a port) the page answers to; unset allows any
 * @param {ReturnType<typeof createSessions>} [o.sessions]  the owner's login; without a password everyone is the owner
 * @param {() => [number, object]} [o.health]  the /healthz status and body
 * @param {(message: string) => void} [o.log]
 */
export function startServer({
  port, settingsFile, status, testAlert, showtimes, seats, ratings, tmdb, schedule, venues, popularity,
  allowedHosts, sessions = createSessions(undefined), health, log = console.log,
}) {
  const allowHost = hostAllowed(allowedHosts);
  if (!allowedHosts?.length) {
    log("ALLOWED_HOSTS is unset, so the page answers to any Host header; set it to the page's hostname to block DNS rebinding");
  }
  const listed = new Map(); // showtime id -> when it stops being accepted by /api/seats
  const statics = new Map(); // file -> {mtimeMs, size, body, etag, encoded}
  const loadStatic = async (file) => {
    const url = new URL(file, UI);
    const info = await stat(url).catch(() => null);
    if (!info?.isFile()) return null;
    const hit = statics.get(file);
    if (hit && hit.mtimeMs === info.mtimeMs && hit.size === info.size) return hit;
    const body = await readFile(url);
    const entry = { mtimeMs: info.mtimeMs, size: info.size, body, etag: etagOf(body), encoded: new Map() };
    statics.set(file, entry);
    return entry;
  };
  let horizon;
  const lookup = programmeLookup(tmdb);
  // ODEON's films and the ones only other cinemas have, with every showing elsewhere.
  const everywhere = () => {
    const local = status?.().snapshot?.films ?? [];
    const merged = venues?.merge(local);
    return { films: merged ? [...local, ...merged.elsewhere] : local, showings: merged?.showings ?? new Map() };
  };
  // Catalogue entries that opened elsewhere and never came here aren't listed.
  const current = (f, showing, starred) => starred || showing || f.releaseDate >= londonDate(Date.now() - RECENT_DAYS * 864e5);
  /** What's on at the IMAX 70mm cinemas, joined to the listed films and the owner's stars. */
  const imaxProgramme = (films, following) => (venues?.imax.length
    ? venues.imaxProgramme(films, following.filter((f) => !films.some((g) => g.tmdbId === f.tmdbId)).map((f) => ({ ...f, key: f.key ?? `tmdb:${f.tmdbId}` })))
    : []);
  // A distributor's re-release, identified on TMDB where the title and year allow it.
  const returning = async (row) => {
    const found = tmdb?.enabled ? await lookup(row.title, row.year).catch(() => null) : null;
    return {
      key: `dated:${row.date}:${row.title.toLowerCase()}`, title: row.title, synopsis: "", url: null, originalYear: row.year, ...found,
      status: "following", reRelease: true, distribution: row, ...(!found?.tmdbId && { unidentified: true }),
    };
  };
  // Films the page has been told of that no cinema lists, by key: /api/ratings answers for these too.
  const unlisted = new Map();
  const offer = (films) => {
    for (const f of films) {
      if (!f.tmdbId) continue;
      unlisted.delete(f.key);
      unlisted.set(f.key, f);
      if (unlisted.size > 500) unlisted.delete(unlisted.keys().next().value);
    }
    return films;
  };
  let refreshAt = 0;
  // Serialise settings writes so two quick taps can't lose an update.
  let queue = Promise.resolve();
  const updateSettings = (fn) => {
    const write = queue.then(async () => {
      const s = { ...DEFAULT_SETTINGS, ...(await readJson(settingsFile, {})) };
      fn(s);
      await writeJson(settingsFile, s);
    });
    // Report this failure to its caller, but let the next request read the file afresh.
    queue = write.catch(() => {});
    return write;
  };
  let lastTestAlert = 0;

  const server = createServer(async (req, res) => {
    /**
     * @param {number} code
     * @param {any} body  a string, a Buffer, or anything else to send as JSON
     * @param {string} [type]
     * @param {string} [cache]
     * @param {{etag?: string|boolean, static?: {encoded: Map<string, Buffer>}}} [o]
     *   etag: true hashes the body; static caches compressed copies of a file
     */
    const send = (code, body, type = "application/json; charset=utf-8", cache = "no-store", o = {}) => {
      /** @type {Buffer} */
      let data = typeof body === "string" || Buffer.isBuffer(body) ? Buffer.from(body) : Buffer.from(JSON.stringify(body));
      const headers = {
        "Content-Type": type,
        "Cache-Control": cache,
        "Content-Security-Policy": CSP,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      };
      const compressible = COMPRESSIBLE.test(type) && data.length >= COMPRESS_MIN_BYTES;
      if (compressible) headers.Vary = "Accept-Encoding";
      if (code === 200 && o.etag) {
        const etag = o.etag === true ? etagOf(data) : o.etag;
        headers.ETag = etag;
        if (matches(req.headers["if-none-match"], etag)) {
          res.writeHead(304, headers);
          return res.end();
        }
      }
      const coding = compressible ? encoding(req.headers["accept-encoding"]) : null;
      if (coding) {
        // Files are compressed once, as hard as brotli goes; API answers quickly.
        const cached = o.static?.encoded.get(coding);
        data = cached ?? compress(data, coding, o.static ? 11 : 5);
        if (o.static && !cached) o.static.encoded.set(coding, data);
        headers["Content-Encoding"] = coding;
      }
      headers["Content-Length"] = data.length;
      res.writeHead(code, headers);
      res.end(req.method === "HEAD" ? undefined : data);
    };

    try {
      if (!allowHost(req.headers.host)) {
        res.writeHead(421, { "Content-Type": "text/plain; charset=utf-8" });
        return res.end("Unknown host. Add it to ALLOWED_HOSTS to use this address.\n");
      }
      // Browsers send Origin with every cross-site write; refuse one from another site.
      if (!["GET", "HEAD"].includes(req.method) && req.headers.origin !== undefined && !sameOrigin(req.headers.origin, req.headers.host)) {
        return send(403, { error: "Cross-origin request refused" });
      }
      const { pathname } = new URL(req.url, "http://x");
      const owner = sessions.isOwner(req);
      const reading = req.method === "GET" || req.method === "HEAD"; // HEAD: the same answer, without its body

      if (reading && STATIC[pathname === "/index.html" ? "/" : pathname]) {
        const [file, type] = STATIC[pathname === "/index.html" ? "/" : pathname];
        const entry = await loadStatic(file);
        if (!entry) return send(404, { error: `${file} missing (run npm run build:css?)` });
        // Fonts never change; everything else revalidates so a redeploy shows at once.
        const cache = file.startsWith("fonts/") ? "public, max-age=31536000, immutable" : "no-cache";
        return send(200, entry.body, type, cache, { etag: entry.etag, static: entry });
      }
      if (reading && pathname === "/healthz") {
        const [code, body] = health?.() ?? [200, { ok: true }];
        return send(code, body);
      }

      // Each logo's shape, as classes, because the CSP allows no inline styles.
      if (reading && pathname === "/cinemas.css") {
        return send(200, venues ? logoCss([...venues.list(""), ...venues.imax]) : "", "text/css; charset=utf-8", "no-cache", { etag: true });
      }
      // Logos live in the private data folder, so only names CINEMAS_FILE lists are served.
      if (reading && pathname.startsWith("/logos/")) {
        let name;
        try {
          name = decodeURIComponent(pathname.slice(7));
        } catch {
          return send(400, { error: "Malformed address" });
        }
        const logo = venues?.logos.get(name);
        if (!logo) return send(404, { error: "Not found" });
        return send(200, logo.body, logo.type, "no-cache", { etag: true });
      }

      // A cinema's own poster, for a film nobody else has one for. The address names the picture.
      if (reading && pathname.startsWith("/art/")) {
        const picture = await venues?.art(pathname.slice(5));
        if (!picture) return send(404, { error: "Not found" });
        return send(200, picture.body, picture.type, "public, max-age=604800");
      }

      if (reading && pathname === "/map.json") {
        if (!venues?.map) return send(404, { error: "Not found" });
        return send(200, venues.map, "application/json; charset=utf-8", "no-cache", { etag: true });
      }

      // One cinema's films and times on one day. The other cinemas' are in memory; a day at
      // ODEON costs one request, shared with the films' own pages for a few minutes.
      if (reading && pathname === "/api/programme") {
        const params = new URL(req.url, "http://x").searchParams;
        const { snapshot } = status();
        const venue = venues?.list("").find((c) => c.id === params.get("cinema"));
        if (!venue) return send(404, { error: "No such cinema" });
        if (!snapshot) return send(503, { error: "First check still running" });
        const local = venue.id === "odeon";
        const { showings } = everywhere();
        const days = programmeDays(local ? snapshot.dates : showings, venue.id);
        const asked = params.get("date");
        let at = Math.max(0, days.findIndex((d) => d.date === asked));
        if (!days.length) return send(200, { cinema: venue.id, days, date: null, films: [] });
        const on = async ({ date, films }) => {
          if (!local) return programmeOn(showings, venue.id, date);
          const byId = await showtimes.onDay(date, snapshot.siteIds);
          return films.map((key) => ({ key, showtimes: (snapshot.filmIds.get(key) ?? []).flatMap((id) => byId.get(id) ?? []) })).filter((f) => f.showtimes.length);
        };
        try {
          // ODEON lists today's films until midnight; count only those still to start.
          if (local && days[0].date === businessDate()) {
            const left = await on(days[0]).catch(() => null);
            if (left?.length || (left && (!days[1] || asked === days[0].date))) days[0] = { ...days[0], films: left.map((f) => f.key) };
            else if (left) { days.shift(); at = Math.max(0, at - 1); }
          }
          const films = await on(days[at]);
          return send(200, { cinema: venue.id, days, date: days[at].date, films });
        } catch (err) {
          log(`programme failed: ${err.message}`);
          return send(200, { cinema: venue.id, days, date: days[at].date, films: days[at].films.map((key) => ({ key, showtimes: null })), failed: true });
        }
      }

      if (reading && ["/api/search", "/api/horizon"].includes(pathname)) {
        if (!tmdb?.enabled) return send(503, { error: "TMDB is not configured" });
        try {
          if (pathname === "/api/search") {
            const query = new URL(req.url, "http://x").searchParams.get("q")?.trim();
            if (!query || query.length > 150) return send(400, { error: "Enter a title of up to 150 characters" });
            const films = offer(await searchFilms(tmdb, query));
            const match = scheduleMatcher(upcomingSchedule(schedule));
            const ukDates = status().snapshot?.ukDates;
            return send(200, { films: films.map((f) => {
              const film = { ...f, ukDate: ukDates?.[f.tmdbId] };
              return { ...film, distribution: match(film) };
            }) });
          }
          if (Date.now() >= refreshAt) {
            refreshAt = Date.now() + 12 * 3600_000;
            horizon = discover(tmdb).then((result) => {
              if (result.partial) refreshAt = 0;
              return result;
            });
          }
          const scored = async (list) => {
            await ratings?.fill(list);
            void ratings?.refresh(offer(list));
            return list.map((f) => ({ ...f, scores: ratings?.brief(f.tmdbId) }));
          };
          if (!schedule) {
            const found = await horizon;
            return send(200, { ...found, films: await scored(found.films) });
          }
          const [suggestions, programme] = await Promise.allSettled([horizon, schedule.read()]);
          const listing = programme.status === "fulfilled" ? programme.value : null;
          if (suggestions.status === "rejected") {
            refreshAt = 0;
            if (listing?.unavailable || !listing) throw suggestions.reason;
          }
          const dated = withSchedule(suggestions.status === "fulfilled" ? suggestions.value : { films: [], partial: true },
            listing ?? { rows: [], unavailable: true }, londonDate());
          const [films, returns] = await Promise.all([scored(dated.films), Promise.all(dated.returns.map(returning)).then(scored)]);
          return send(200, { ...dated, films, returns });
        } catch {
          if (pathname === "/api/horizon") refreshAt = 0;
          return send(502, { error: "Couldn't reach TMDB. Try again later." });
        }
      }

      if (reading && pathname === "/api/films") {
        const { snapshot, lastError, nextCheckAt } = status();
        if (!snapshot) return send(503, { error: lastError ? `First check failed: ${lastError}` : "First check still running" });
        const saved = { ...DEFAULT_SETTINGS, ...(await readJson(settingsFile, {})) };
        // A guest starts from the owner's choice of listings, and learns nothing else of theirs.
        const settings = owner ? saved : { showEvents: saved.showEvents, showIndian: saved.showIndian };
        const following = settings.following ?? [];
        const isWatched = watchMatcher(settings);
        const markOf = markMatcher(settings);
        const scheduleRows = upcomingSchedule(schedule);
        const match = scheduleMatcher(scheduleRows);
        const all = everywhere();
        await ratings?.load().catch(() => {});
        const films = all.films
          .map((f) => {
            const here = snapshot.dates.get(f.key) ?? [];
            const at = whereShowing(here, all.showings.get(f.key));
            const d = Object.values(at).flat().sort(); // the first and last date anywhere
            const tmdbId = listingId(f, following);
            return {
              ...f,
              tmdbId,
              indian: isIndian(f),
              watched: isWatched({ ...f, tmdbId }),
              mark: markOf({ ...f, tmdbId }), // Booked: {key, state, at}
              // The last date of a run that has ended, so the page can file it under Past.
              lastShown: d.length ? null : snapshot.lastShown?.get(f.key) ?? null,
              ...(popularity && { popularity: popularity.get(tmdbId), backdrop: popularity.backdrop(tmdbId) }),
              scores: ratings?.brief(tmdbId),
              ...(venues && { at }), // cinema id -> [first date, last date]
              distribution: match(f),
              status: d.length ? "bookable" : "upcoming",
              firstDate: d[0] ?? null,
              saleSince: snapshot.saleSince?.get(f.key) || null,
              lastDate: d.at(-1) ?? null,
              freshDates: snapshot.freshDates?.get(f.key) ?? [], // screening dates added in the last 48 hours
            };
          })
          .filter((f) => current(f, f.status === "bookable", f.watched))
          .sort((a, b) => a.releaseDate.localeCompare(b.releaseDate) || a.title.localeCompare(b.title));
        const imax = new Set(imaxProgramme(films, following).map(({ film }) => film.key));
        for (const f of films) if (imax.has(f.key)) f.imax = true;
        offer(following.map((f) => ({ ...f, key: f.key ?? `tmdb:${f.tmdbId}` })));
        void ratings?.refresh([...films, ...following]); // for the next look; this one never waits
        return send(200, {
          owner,
          login: sessions.enabled,
          cinema: snapshot.cinema,
          cinemas: venues?.several ? venues.list(snapshot.cinema) : undefined,
          map: venues?.map ? true : undefined,
          imax: venues?.imax.length ? [...imax] : undefined, // the films on in IMAX 70mm, listed here or not
          alertAll: settings.alertAll,
          ukAlerts: settings.ukAlerts,
          showEvents: settings.showEvents,
          showIndian: settings.showIndian,
          checkedAt: snapshot.checkedAt,
          nextCheckAt,
          lastError: lastError && !owner ? "Couldn't reach ODEON" : lastError,
          deliveryError: (owner && snapshot.deliveryError) || null,
          reReleases: tmdb?.enabled ? (snapshot.tmdbError ? "degraded" : "on") : "off",
          discovery: Boolean(tmdb?.enabled),
          scheduleStatus: schedule ? (schedule.current.unavailable ? "unavailable" : schedule.current.stale ? "stale" : "current") : undefined,
          following: following.filter((f) => !films.some((local) => local.tmdbId === f.tmdbId))
            .map((f) => {
              const key = f.key ?? `tmdb:${f.tmdbId}`;
              const film = { ...f, key, watched: true, mark: markOf({ ...f, key }), ukDate: snapshot.ukDates?.[f.tmdbId], ...(popularity && { popularity: popularity.get(f.tmdbId), backdrop: popularity.backdrop(f.tmdbId) }), scores: ratings?.brief(f.tmdbId) };
              return { ...film, distribution: match(film) };
            }),
          scores: Boolean(ratings?.enabled),
          marks: settings.marks ?? {},
          films,
        }, undefined, "private, no-cache", { etag: true });
      }

      if (reading && pathname === "/api/seats") {
        const ids = [...new Set((new URL(req.url, "http://x").searchParams.get("ids") ?? "").split(",").filter(Boolean))];
        if (!ids.length || ids.length > MAX_SEAT_IDS || !ids.every((id) => /^\d+-\d+$/.test(id))) {
          return send(400, { error: `Expected ids=<showtime id>,... (at most ${MAX_SEAT_IDS})` });
        }
        // Each id costs a request to ODEON from this IP, so only ones this page was shown.
        const now = Date.now();
        const known = ids.filter((id) => listed.get(id) > now);
        const out = Object.fromEntries(ids.map((id) => [id, null]));
        try {
          if (known.length) Object.assign(out, await seats(known));
        } catch (err) {
          if (err.code === "BUSY") return send(503, { error: err.message });
          throw err;
        }
        return send(200, out);
      }

      if (reading && pathname === "/api/ratings") {
        const key = new URL(req.url, "http://x").searchParams.get("key") ?? "";
        const film = everywhere().films.find((f) => f.key === key) ?? unlisted.get(key);
        if (!ratings?.enabled) return send(200, { ratings: [] });
        await ratings.load().catch(() => {});
        // A page open since before a restart can name one this run hasn't offered: its saved scores will do.
        const id = film?.tmdbId ?? (ratings.held(key.match(/^tmdb:(\d+)$/)?.[1]) && Number(key.slice(5)));
        if (!id) return send(200, { ratings: [] });
        try {
          return send(200, { ratings: await ratings.forFilm(id, film) });
        } catch (err) {
          return send(502, { error: err.message });
        }
      }

      // What's on at the IMAX 70mm cinemas, or with a key one film's times there. It's all in
      // memory, so this asks nobody.
      if (reading && pathname === "/api/imax") {
        const key = new URL(req.url, "http://x").searchParams.get("key");
        const settings = owner ? { ...DEFAULT_SETTINGS, ...(await readJson(settingsFile, {})) } : {};
        const isWatched = watchMatcher(settings);
        const { following = [] } = settings;
        const all = everywhere();
        const dates = status().snapshot?.dates;
        const films = all.films.map((f) => ({ ...f, tmdbId: listingId(f, following) }))
          .filter((f) => current(f, dates?.get(f.key)?.length || all.showings.get(f.key)?.length, isWatched(f)));
        const programme = imaxProgramme(films, following);
        if (key != null) return send(200, { cinemas: programme.find(({ film }) => film.key === key)?.cinemas ?? [] });
        await ratings?.load().catch(() => {});
        void ratings?.refresh(offer(programme.map(({ film }) => film)));
        return send(200, {
          cinemas: venues?.imaxCinemas() ?? [],
          // Enough of each film to show it and open its page when no list has it.
          films: programme.map(({ film: f, cinemas }) => ({
            key: f.key, tmdbId: f.tmdbId ?? null, title: f.title, runtime: f.runtime ?? null, certificate: f.certificate ?? null, certIcon: f.certIcon ?? null,
            synopsis: f.synopsis ?? "", poster: f.poster ?? null, tmdbPoster: f.tmdbPoster ?? null, art: f.art ?? null,
            reRelease: Boolean(f.reRelease), originalYear: f.originalYear ?? null, event: Boolean(f.event), indian: isIndian(f),
            url: f.tmdbId ? `https://www.themoviedb.org/movie/${f.tmdbId}` : null, status: "following",
            ...(!f.tmdbId && !films.includes(f) && { unidentified: true }), // nothing to star it by
            scores: ratings?.brief(f.tmdbId), ...(popularity && { backdrop: popularity.backdrop(f.tmdbId) }), cinemas,
          })),
        });
      }

      if (reading && pathname === "/api/showtimes") {
        const key = new URL(req.url, "http://x").searchParams.get("key") ?? "";
        const { snapshot } = status();
        const ids = snapshot?.filmIds?.get(key);
        const dates = snapshot?.dates.get(key);
        const here = Boolean(ids && dates?.length);
        const [local, others] = await Promise.allSettled([
          here ? showtimes(ids, dates, snapshot.siteIds) : { days: [], more: false },
          snapshot && venues ? venues.showings(key, snapshot.films) : [],
        ]);
        const elsewhere = others.status === "fulfilled" ? others.value : [];
        if (!here && !elsewhere.length) return send(404, { error: "No screenings for that film" });
        if (local.status === "rejected") {
          log(`showtimes failed: ${local.reason.message}`);
          if (!elsewhere.length) return send(502, { error: `ODEON didn't return times: ${local.reason.message}` });
        }
        const result = local.status === "fulfilled" ? local.value : { days: [], more: false, missing: ["odeon"] };
        if (result?.failed) log(`showtimes: ODEON has no answer for ${result.failed.join(", ")}`);
        const until = Date.now() + SHOWTIME_ID_TTL_MS;
        for (const day of result?.days ?? []) for (const s of day.showtimes) listed.set(s.id, until);
        if (listed.size > 5000) for (const [id, t] of listed) if (t <= Date.now()) listed.delete(id);
        return send(200, venues ? { ...result, days: mergeDays(result.days, elsewhere) } : result);
      }

      const signing = sessions.enabled && ["/api/login", "/api/logout"].includes(pathname);
      if (req.method === "POST" && (signing || ["/api/watch", "/api/mark", "/api/settings", "/api/test-alert"].includes(pathname))) {
        // A JSON content type forces a CORS preflight, so other sites can't post here.
        if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return send(415, { error: "Expected application/json" });
        if (!owner && !signing) return send(401, { error: "Sign in to change this" });
        let raw = "";
        for await (const chunk of req) {
          raw += chunk;
          if (raw.length > 4096) return send(413, { error: "Body too large" });
        }
        let body;
        try {
          body = raw ? JSON.parse(raw) : {};
        } catch {
          return send(400, { error: "Invalid JSON" });
        }

        if (pathname === "/api/login") {
          const password = body?.password;
          if (typeof password !== "string" || !password) return send(400, { error: "Enter the password" });
          const result = await sessions.signIn(req, password);
          if (!result) {
            log("login: wrong password");
            return send(401, { error: "That password isn't right" });
          }
          if ("wait" in result) return send(429, { error: `Too many tries. Try again in ${plural(Math.ceil(result.wait / 60_000), "minute")}` });
          res.setHeader("Set-Cookie", result.cookie);
          log("login: owner signed in");
        } else if (pathname === "/api/logout") {
          res.setHeader("Set-Cookie", sessions.signOut(req));
        } else if (pathname === "/api/watch") {
          const { key, watched } = body ?? {};
          if (typeof key !== "string" || !key || key.length > 200 || typeof watched !== "boolean") {
            return send(400, { error: "Expected {key: string, watched: boolean}" });
          }
          const external = /^tmdb:([1-9]\d{0,9})$/.exec(key);
          const local = !external && everywhere().films.find((f) => f.key === key);
          /** @type {any} */
          let item = watched && local?.tmdbId ? localProfile(local) : null;
          if (external && watched) {
            const id = Number(external[1]);
            if (!tmdb?.enabled) return send(503, { error: "TMDB is not configured" });
            try {
              item = profile(await tmdb.get(`movie/${id}`, { language: "en-GB" }));
              if (item.tmdbId !== id) throw new Error("Unexpected film");
            } catch {
              return send(502, { error: "Couldn't verify this film with TMDB" });
            }
          }
          await updateSettings((s) => {
            const id = external ? Number(external[1]) : listingId(local, s.following ?? []);
            const set = new Set(s.watch);
            if (item) {
              s.following = [...(s.following ?? []).filter((f) => f.tmdbId !== id), item];
              set.delete(key);
            } else if (watched) {
              set.add(key);
            } else {
              if (id && s.following) s.following = s.following.filter((f) => f.tmdbId !== id);
              set.delete(key);
            }
            s.watch = [...set].sort();
          });
          log(`watchlist: ${watched ? "+" : "-"} ${key}`);
        } else if (pathname === "/api/mark") {
          const { key, state } = body ?? {};
          if (typeof key !== "string" || !key || key.length > 200 || !(state === null || MARK_STATES.includes(state))) {
            return send(400, { error: "Expected {key: string, state: \"booked\" | null}" });
          }
          await updateSettings((s) => {
            s.marks = withMark(s.marks, key, state, new Date().toISOString());
          });
          log(`marks: ${key} ${state ?? "cleared"}`);
        } else if (pathname === "/api/settings") {
          const patch = {};
          for (const k of ["alertAll", "showEvents", "showIndian", "ukAlerts"]) {
            if (k in (body ?? {})) {
              if (typeof body[k] !== "boolean") return send(400, { error: `${k} must be a boolean` });
              patch[k] = body[k];
            }
          }
          if (!Object.keys(patch).length) return send(400, { error: "Expected alertAll, showEvents, showIndian or ukAlerts" });
          await updateSettings((s) => Object.assign(s, patch));
          log(`settings: ${JSON.stringify(patch)}`);
        } else {
          const wait = lastTestAlert + TEST_ALERT_COOLDOWN_MS - Date.now();
          if (wait > 0) return send(429, { error: `Wait ${Math.ceil(wait / 1000)}s before sending another test` });
          lastTestAlert = Date.now();
          try {
            await testAlert();
          } catch (err) {
            if (err.code === "NO_WEBHOOK") return send(409, { error: err.message });
            return send(502, { error: `Discord didn't accept it: ${err.message}` });
          }
          log("sent test alert");
        }
        return send(200, { ok: true });
      }

      send(404, { error: "Not found" });
    } catch (err) {
      log(`http error: ${err.message}`);
      if (!res.headersSent) send(500, { error: "Internal error" });
    }
  });

  server.on("error", (/** @type {NodeJS.ErrnoException} */ err) => {
    // The alert loop carries on without the page.
    const hint = err.code === "EADDRINUSE" ? `port ${port} is already in use; set PORT to a free port, or 0 to turn the page off`
      : err.code === "EACCES" ? `no permission to listen on port ${port}` : err.message;
    log(`watchlist UI unavailable: ${hint}`);
  });
  server.listen(port, () => log(`watchlist UI on port ${port}`));
  return server;
}
