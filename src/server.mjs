// Watchlist web UI: serves src/ui/ and a small JSON API.
// No auth - expose it only on a private network (e.g. behind Caddy on Tailscale).

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { DEFAULT_SETTINGS, readJson, writeJson } from "./check.mjs";
import { MAX_SEAT_IDS } from "./showtimes.mjs";

const UI = new URL("./ui/", import.meta.url);
const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/app.css": ["app.css", "text/css; charset=utf-8"],
  "/icon.svg": ["icon.svg", "image/svg+xml"],
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json"],
  "/fonts/archivo-latin.woff2": ["fonts/archivo-latin.woff2", "font/woff2"],
};
const RECENT_DAYS = 7; // a film released this recently may still arrive here
const TEST_ALERT_COOLDOWN_MS = 60_000;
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
 * @param {boolean} o.tmdbEnabled
 */
export function startServer({ port, settingsFile, status, testAlert, showtimes, seats, ratings, tmdbEnabled, log = console.log }) {
  // Serialise settings writes so two quick taps can't lose an update.
  let queue = Promise.resolve();
  const updateSettings = (fn) =>
    (queue = queue.then(async () => {
      const s = { ...DEFAULT_SETTINGS, ...(await readJson(settingsFile, {})) };
      fn(s);
      await writeJson(settingsFile, s);
    }));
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

      if (req.method === "GET" && pathname === "/api/films") {
        const { snapshot, lastError, nextCheckAt } = status();
        if (!snapshot) return send(503, { error: lastError ? `First check failed: ${lastError}` : "First check still running" });
        const settings = { ...DEFAULT_SETTINGS, ...(await readJson(settingsFile, {})) };
        const watch = new Set(settings.watch);
        const recent = new Date(Date.now() - RECENT_DAYS * 864e5).toISOString().slice(0, 10);
        const films = snapshot.films
          .map((f) => {
            const d = snapshot.dates.get(f.key) ?? [];
            return {
              ...f,
              watched: watch.has(f.key),
              status: d.length ? "bookable" : "upcoming",
              firstDate: d[0] ?? null,
              lastDate: d.at(-1) ?? null,
              freshDates: snapshot.freshDates?.get(f.key) ?? [], // screening dates added in the last 48 hours
            };
          })
          // Drop catalogue entries that opened elsewhere and never came here.
          .filter((f) => f.watched || f.status === "bookable" || f.releaseDate >= recent)
          .sort((a, b) => a.releaseDate.localeCompare(b.releaseDate) || a.title.localeCompare(b.title));
        return send(200, {
          cinema: snapshot.cinema,
          alertAll: settings.alertAll,
          showEvents: settings.showEvents,
          checkedAt: snapshot.checkedAt,
          nextCheckAt,
          lastError,
          reReleases: tmdbEnabled ? (snapshot.tmdbError ? "degraded" : "on") : "off",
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
          await updateSettings((s) => {
            const set = new Set(s.watch);
            watched ? set.add(key) : set.delete(key);
            s.watch = [...set].sort();
          });
          log(`watchlist: ${watched ? "+" : "-"} ${key}`);
        } else if (pathname === "/api/settings") {
          const patch = {};
          for (const k of ["alertAll", "showEvents"]) {
            if (k in (body ?? {})) {
              if (typeof body[k] !== "boolean") return send(400, { error: `${k} must be a boolean` });
              patch[k] = body[k];
            }
          }
          if (!Object.keys(patch).length) return send(400, { error: "Expected {alertAll?: boolean, showEvents?: boolean}" });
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
