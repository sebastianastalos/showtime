// Watchlist web UI: serves src/ui/index.html and a small JSON API.
// No auth - expose it only on a private network (e.g. behind Caddy on Tailscale).

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { DEFAULT_SETTINGS, readJson, writeJson } from "./check.mjs";

const PAGE = new URL("./ui/index.html", import.meta.url);
const UPCOMING_GRACE_DAYS = 30; // keep recently released, not-yet-showing films in the list
const CSP =
  "default-src 'self'; img-src 'self' https://vwc.odeon.co.uk; style-src 'self' 'unsafe-inline'; " +
  "script-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * @param {object} o
 * @param {number} o.port
 * @param {string} o.settingsFile
 * @param {() => {snapshot: any, lastError: string|null}} o.status  latest check result
 */
export function startServer({ port, settingsFile, status, log = console.log }) {
  // Serialise settings writes so two quick taps can't lose an update.
  let queue = Promise.resolve();
  const updateSettings = (fn) =>
    (queue = queue.then(async () => {
      const s = { ...DEFAULT_SETTINGS, ...(await readJson(settingsFile, {})) };
      fn(s);
      await writeJson(settingsFile, s);
    }));

  const server = createServer(async (req, res) => {
    const send = (code, body, type = "application/json; charset=utf-8") => {
      res.writeHead(code, {
        "Content-Type": type,
        "Cache-Control": "no-store",
        "Content-Security-Policy": CSP,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };

    try {
      const { pathname } = new URL(req.url, "http://x");

      if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
        return send(200, await readFile(PAGE, "utf8"), "text/html; charset=utf-8");
      }
      if (req.method === "GET" && pathname === "/healthz") return send(200, { ok: true });

      if (req.method === "GET" && pathname === "/api/films") {
        const { snapshot, lastError } = status();
        if (!snapshot) return send(503, { error: lastError ? `First check failed: ${lastError}` : "First check still running" });
        const settings = { ...DEFAULT_SETTINGS, ...(await readJson(settingsFile, {})) };
        const watch = new Set(settings.watch);
        const cutoff = new Date(Date.now() - UPCOMING_GRACE_DAYS * 864e5).toISOString().slice(0, 10);
        const films = snapshot.films
          .map((f) => {
            const d = snapshot.dates.get(f.key) ?? [];
            return { ...f, watched: watch.has(f.key), status: d.length ? "bookable" : "upcoming", firstDate: d[0] ?? null, lastDate: d.at(-1) ?? null };
          })
          .filter((f) => f.watched || (f.status === "upcoming" && f.releaseDate >= cutoff))
          .sort((a, b) => a.releaseDate.localeCompare(b.releaseDate) || a.title.localeCompare(b.title));
        return send(200, { cinema: snapshot.cinema, alertAll: settings.alertAll, checkedAt: snapshot.checkedAt, lastError, films });
      }

      if (req.method === "POST" && (pathname === "/api/watch" || pathname === "/api/settings")) {
        // A JSON content type forces a CORS preflight, so other sites can't post here.
        if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return send(415, { error: "Expected application/json" });
        let raw = "";
        for await (const chunk of req) {
          raw += chunk;
          if (raw.length > 4096) return send(413, { error: "Body too large" });
        }
        let body;
        try {
          body = JSON.parse(raw);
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
        } else {
          if (typeof body?.alertAll !== "boolean") return send(400, { error: "Expected {alertAll: boolean}" });
          await updateSettings((s) => (s.alertAll = body.alertAll));
          log(`settings: alertAll=${body.alertAll}`);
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
