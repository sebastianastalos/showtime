// Watchlist web UI: serves src/ui/ and a small JSON API.
// No auth - expose it only on a private network (e.g. behind Caddy on Tailscale).

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { DEFAULT_SETTINGS } from "./check.mjs";
import { readJson, writeJson } from "./store.mjs";
import { MAX_SEAT_IDS } from "./showtimes.mjs";
import { discover, listingId, localProfile, profile, searchFilms } from "./horizon.mjs";
import { scheduleMatcher, withSchedule, titleKey } from "./sources.mjs";
import { programmeLookup } from "./programme.mjs";

const UI = new URL("./ui/", import.meta.url);
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/booking.js": ["booking.js", "text/javascript; charset=utf-8"],
  "/app.css": ["app.css", "text/css; charset=utf-8"],
  "/icon.svg": ["icon.svg", "image/svg+xml"],
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json"],
  "/fonts/instrument-sans-latin.woff2": ["fonts/instrument-sans-latin.woff2", "font/woff2"],
};
const RECENT_DAYS = 7; // a film released this recently may still arrive here
const TEST_ALERT_COOLDOWN_MS = 60_000;
const upcomingSchedule = (schedule) => {
  const today = new Date().toISOString().slice(0, 10);
  return schedule?.current.rows.filter((row) => row.date >= today) ?? [];
};
const CSP =
  "default-src 'self'; img-src 'self' data: https://vwc.odeon.co.uk https://image.tmdb.org; style-src 'self'; script-src 'self'; " +
  "font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * @param {object} o
 * @param {number} o.port
 * @param {string} o.settingsFile
 * @param {() => {snapshot: any, lastError: string|null, nextCheckAt: string|null}} o.status
 * @param {() => Promise<void>} o.testAlert  posts a test message to the webhook
 * @param {(filmIds: string[], dates: string[], siteIds: string[]) => Promise<any>} o.showtimes
 * @param {(ids: string[]) => Promise<any>} o.seats  how full each showtime is
 * @param {import("./ratings.mjs").Ratings} [o.ratings]  review scores, when MDBLIST_API_KEY is set
 * @param {import("./tmdb.mjs").Tmdb} [o.tmdb]
 * @param {ReturnType<import("./sources.mjs").feed>} [o.schedule]
 * @param {ReturnType<import("./sources.mjs").nearbyProgrammes>} [o.nearby]
 * @param {ReturnType<import("./history.mjs").historyReader>} [o.history]
 */
export function startServer({ port, settingsFile, status, testAlert, showtimes, seats, ratings, tmdb, schedule, nearby, history, log = console.log }) {
  let horizon;
  const lookup = programmeLookup(tmdb);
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
    const send = (code, body, type = "application/json; charset=utf-8", cache = "no-store") => {
      res.writeHead(code, {
        "Content-Type": type,
        "Cache-Control": cache,
        "Content-Security-Policy": CSP,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      });
      res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };

    try {
      const { pathname } = new URL(req.url, "http://x");

      if (req.method === "GET" && STATIC[pathname === "/index.html" ? "/" : pathname]) {
        const [file, type] = STATIC[pathname === "/index.html" ? "/" : pathname];
        const body = await readFile(new URL(file, UI)).catch(() => null);
        if (!body) return send(404, { error: `${file} missing (run npm run build:css?)` });
        // Fonts never change; everything else revalidates so a redeploy shows at once.
        return send(200, body, type, file.startsWith("fonts/") ? "public, max-age=31536000, immutable" : "no-cache");
      }
      if (req.method === "GET" && pathname === "/healthz") return send(200, { ok: true });

      if (req.method === "GET" && pathname === "/api/programme-art") {
        if (!tmdb?.enabled) return send(200, null);
        const params = new URL(req.url, "http://x").searchParams;
        const title = params.get("title")?.trim();
        const year = params.get("year");
        if (!title || title.length > 200 || (year !== null && !/^[12]\d{3}$/.test(year))) return send(400, { error: "Invalid title or year" });
        try {
          return send(200, await lookup(title, Number(year) || null));
        } catch {
          return send(502, { error: "Poster lookup unavailable" });
        }
      }

      if (req.method === "GET" && ["/api/search", "/api/horizon"].includes(pathname)) {
        if (!tmdb?.enabled) return send(503, { error: "TMDB is not configured" });
        try {
          if (pathname === "/api/search") {
            const query = new URL(req.url, "http://x").searchParams.get("q")?.trim();
            if (!query || query.length > 150) return send(400, { error: "Enter a title of up to 150 characters" });
            const films = await searchFilms(tmdb, query);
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
          if (!schedule) return send(200, await horizon);
          const [suggestions, programme] = await Promise.allSettled([horizon, schedule.read()]);
          if (suggestions.status === "rejected") {
            refreshAt = 0;
            if (programme.value?.unavailable || !programme.value) throw suggestions.reason;
          }
          return send(200, withSchedule(suggestions.value ?? { films: [], partial: true },
            programme.value ?? { rows: [], unavailable: true }, new Date().toISOString().slice(0, 10)));
        } catch {
          if (pathname === "/api/horizon") refreshAt = 0;
          return send(502, { error: "Couldn't reach TMDB. Try again later." });
        }
      }

      if (req.method === "GET" && pathname === "/api/films") {
        const { snapshot, lastError, nextCheckAt } = status();
        if (!snapshot) return send(503, { error: lastError ? `First check failed: ${lastError}` : "First check still running" });
        const settings = { ...DEFAULT_SETTINGS, ...(await readJson(settingsFile, {})) };
        const watch = new Set(settings.watch);
        const following = settings.following ?? [];
        const ids = new Set(following.map((f) => f.tmdbId));
        const scheduleRows = upcomingSchedule(schedule);
        const match = scheduleMatcher(scheduleRows);
        const recent = new Date(Date.now() - RECENT_DAYS * 864e5).toISOString().slice(0, 10);
        const films = snapshot.films
          .map((f) => {
            const d = snapshot.dates.get(f.key) ?? [];
            const tmdbId = listingId(f, following);
            return {
              ...f,
              tmdbId,
              watched: watch.has(f.key) || ids.has(tmdbId),
              distribution: match(f),
              status: d.length ? "bookable" : "upcoming",
              firstDate: d[0] ?? null,
              saleSince: snapshot.saleSince?.get(f.key) || null,
              lastDate: d.at(-1) ?? null,
              freshDates: snapshot.freshDates?.get(f.key) ?? [], // screening dates added in the last 48 hours
            };
          })
          // Drop catalogue entries that opened elsewhere and never came here.
          .filter((f) => watch.has(f.key) || f.status === "bookable" || f.releaseDate >= recent)
          .sort((a, b) => a.releaseDate.localeCompare(b.releaseDate) || a.title.localeCompare(b.title));
        const past = await history?.();
        const listed = new Set(past ? [...films, ...scheduleRows].map((f) => titleKey(f.title)) : []);
        const seasonal = past?.seasonal.filter((s) => !listed.has(titleKey(s.title))).slice(0, 8);
        return send(200, {
          cinema: snapshot.cinema,
          history: past && { weekly: past.weekly, seasonal },
          nearby: nearby?.listings(),
          alertAll: settings.alertAll,
          ukAlerts: settings.ukAlerts,
          showEvents: settings.showEvents,
          checkedAt: snapshot.checkedAt,
          nextCheckAt,
          lastError,
          reReleases: tmdb?.enabled ? (snapshot.tmdbError ? "degraded" : "on") : "off",
          discovery: Boolean(tmdb?.enabled),
          scheduleStatus: schedule ? (schedule.current.unavailable ? "unavailable" : schedule.current.stale ? "stale" : "current") : undefined,
          following: following.filter((f) => !films.some((local) => local.tmdbId === f.tmdbId))
            .map((f) => {
              const film = { ...f, watched: true, ukDate: snapshot.ukDates?.[f.tmdbId] };
              return { ...film, distribution: match(film) };
            }),
          scores: Boolean(ratings?.enabled),
          films,
        });
      }

      if (req.method === "GET" && pathname === "/api/seats") {
        const ids = [...new Set((new URL(req.url, "http://x").searchParams.get("ids") ?? "").split(",").filter(Boolean))];
        if (!ids.length || ids.length > MAX_SEAT_IDS || !ids.every((id) => /^\d+-\d+$/.test(id))) {
          return send(400, { error: `Expected ids=<showtime id>,... (at most ${MAX_SEAT_IDS})` });
        }
        return send(200, await seats(ids));
      }

      if (req.method === "GET" && pathname === "/api/ratings") {
        const key = new URL(req.url, "http://x").searchParams.get("key") ?? "";
        const film = status().snapshot?.films.find((f) => f.key === key);
        if (!film?.tmdbId || !ratings?.enabled) return send(200, { ratings: [] });
        try {
          return send(200, { ratings: await ratings.forFilm(film.tmdbId) });
        } catch (err) {
          return send(502, { error: err.message });
        }
      }

      if (req.method === "GET" && pathname === "/api/showtimes") {
        const key = new URL(req.url, "http://x").searchParams.get("key") ?? "";
        const { snapshot } = status();
        const ids = snapshot?.filmIds?.get(key);
        const dates = snapshot?.dates.get(key);
        if (!ids || !dates?.length) return send(404, { error: "No screenings for that film" });
        try {
          return send(200, await showtimes(ids, dates, snapshot.siteIds));
        } catch (err) {
          log(`showtimes failed: ${err.message}`);
          return send(502, { error: `ODEON didn't return times: ${err.message}` });
        }
      }

      if (req.method === "POST" && ["/api/watch", "/api/settings", "/api/test-alert"].includes(pathname)) {
        // A JSON content type forces a CORS preflight, so other sites can't post here.
        if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return send(415, { error: "Expected application/json" });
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

        if (pathname === "/api/watch") {
          const { key, watched } = body ?? {};
          if (typeof key !== "string" || !key || key.length > 200 || typeof watched !== "boolean") {
            return send(400, { error: "Expected {key: string, watched: boolean}" });
          }
          const external = /^tmdb:([1-9]\d{0,9})$/.exec(key);
          const local = !external && status?.().snapshot?.films.find((f) => f.key === key);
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
        } else if (pathname === "/api/settings") {
          const patch = {};
          for (const k of ["alertAll", "showEvents", "ukAlerts"]) {
            if (k in (body ?? {})) {
              if (typeof body[k] !== "boolean") return send(400, { error: `${k} must be a boolean` });
              patch[k] = body[k];
            }
          }
          if (!Object.keys(patch).length) return send(400, { error: "Expected alertAll, showEvents or ukAlerts" });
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

  server.listen(port, () => log(`watchlist UI on port ${port}`));
  return server;
}
