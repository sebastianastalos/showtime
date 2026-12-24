// Entry point.
//
//   node src/main.mjs              one check
//   node src/main.mjs --dry-run    one check; print alerts, don't post or save
//   node src/main.mjs --loop       check every CHECK_EVERY_MINUTES (default 5), forever
//
// Settings come from the environment (a .env file is read if present), falling back
// to config.json:
//   CINEMAS              comma-separated ODEON site ids (find with src/cinemas.mjs)
//   WEBHOOK_URL          Discord incoming webhook; unset = print to console
//   STATE_FILE           where seen films are kept (default ./state.json)
//   SETTINGS_FILE        watchlist + alert settings (default settings.json beside STATE_FILE)
//   CHECK_EVERY_MINUTES  loop interval (default 5; each check is one small request per cinema)
//   FAST_CHECK_WINDOW    when ODEON usually releases next week's times, London time (default
//                        "Tue,Wed 15:00-20:00"; "off" disables)
//   FAST_CHECK_EVERY_MINUTES  loop interval inside that window (default 1)
//   CATALOGUE_EVERY_MINUTES  how often the full film catalogue is refreshed (default 30)
//   ALERT_AFTER_FAILURES consecutive failed checks before a warning is posted (default: after 3 hours
//                        of failures, or 20 minutes inside FAST_CHECK_WINDOW)
//   PORT                 watchlist web UI port in --loop mode (default 8080; 0 = off)
//   TMDB_API_KEY         optional TMDB key or read token for re-releases, film search and UK dates
//   TMDB_CACHE_FILE      lookup cache (default tmdb-cache.json beside STATE_FILE)
//   SHOWTIMES_API_TOKEN  showtimes-api.com token, for cinemas of type "showtimes" in CINEMAS_FILE
//   MDBLIST_API_KEY      optional MDBList key, for IMDb, Rotten Tomatoes and Letterboxd scores (needs TMDB)
//   RATINGS_CACHE_FILE   score cache (default ratings-cache.json beside STATE_FILE)
//   CINEMAS_FILE         other local cinemas to show beside ODEON (default cinemas.json beside STATE_FILE)
//   RELEASE_LOG_FILE     log of when each film and date first appeared (default releases.jsonl beside STATE_FILE)

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { alertDetails, check, readJson } from "./check.mjs";
import { FDA, feed, parseSchedule } from "./sources.mjs";
import { createVenues, loadVenues } from "./venues.mjs";
import { failureWarnings } from "./loop.mjs";
import { addShowtimes, sendAlerts, sendText, webhookProblem } from "./notify.mjs";
import { healthReport, startServer } from "./server.mjs";
import { createSessions, SHORT_PASSWORD } from "./session.mjs";
import { intEnv, listEnv } from "./env.mjs";
import { createSeats, createShowtimes } from "./showtimes.mjs";
import { Ratings } from "./ratings.mjs";
import { createPopularity } from "./popularity.mjs";
import { nextDelay, parseWindow } from "./releases.mjs";
import { Tmdb } from "./tmdb.mjs";
import { effectiveWatch } from "./watchlist.mjs";

try {
  process.loadEnvFile(new URL("../.env", import.meta.url));
} catch (err) {
  if (err.code !== "ENOENT") throw err; // a .env that exists but can't be read is a mistake
}

const stamp = () => new Date().toISOString();
// A stray rejected promise is logged, not fatal: the alert loop should keep running.
process.on("unhandledRejection", (/** @type {any} */ reason) => console.error(`[${stamp()}] unhandled rejection: ${reason?.stack ?? reason}`));
process.on("uncaughtException", (err) => {
  console.error(`[${stamp()}] uncaught exception: ${err?.stack ?? err}`);
  process.exit(1);
});

const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const config = JSON.parse(await readFile(new URL("../config.json", import.meta.url), "utf8"));
const env = process.env;

const opts = {
  cinemas: (env.CINEMAS ?? config.cinemas.join(",")).split(",").map((s) => s.trim()).filter(Boolean),
  ignore: config.ignore ?? [],
  stateFile: env.STATE_FILE || fileURLToPath(new URL("../state.json", import.meta.url)),
  webhook: dryRun ? "" : env.WEBHOOK_URL?.trim() || "",
  dryRun,
  log: (m) => console.log(`[${new Date().toISOString()}] ${m}`),
};
opts.settingsFile = env.SETTINGS_FILE || join(dirname(opts.stateFile), "settings.json");
opts.releaseLog = env.RELEASE_LOG_FILE || join(dirname(opts.stateFile), "releases.jsonl");
opts.tmdb = new Tmdb({ key: env.TMDB_API_KEY, cacheFile: env.TMDB_CACHE_FILE || join(dirname(opts.stateFile), "tmdb-cache.json"), log: opts.log });

if (!opts.cinemas.length) {
  console.error("No cinemas configured. Set CINEMAS (or config.json \"cinemas\"); find ids with `node src/cinemas.mjs <town>`.");
  process.exit(1);
}
// A webhook that would refuse every alert is a configuration error, not something to retry.
const webhookError = webhookProblem(opts.webhook);
if (webhookError) {
  console.error(`[${stamp()}] ${webhookError}. Showtime won't start until WEBHOOK_URL is fixed.`);
  process.exit(1);
}

if (!args.has("--loop")) {
  await check(opts);
} else {
  const every = intEnv("CHECK_EVERY_MINUTES", 5, { min: 1 }) * 60_000;
  const fast = intEnv("FAST_CHECK_EVERY_MINUTES", 1, { min: 1 }) * 60_000;
  const fastWindow = parseWindow(env.FAST_CHECK_WINDOW ?? "Tue,Wed 15:00-20:00");
  const warnings = failureWarnings({
    send: (text) => sendText(opts.webhook, text), alertAfter: intEnv("ALERT_AFTER_FAILURES", 0, { min: 0 }), fastWindow,
  });
  // Kept between checks: the ODEON client and its token, the catalogue, the page's film list.
  const cache = {};
  const catalogueEveryMs = intEnv("CATALOGUE_EVERY_MINUTES", 30, { min: 1 }) * 60_000;
  let latest = { snapshot: null, lastError: null, nextCheckAt: null };
  // PID 1 in a container gets no default signal handlers, so exit explicitly, but let a
  // check and its deliveries finish first: Docker waits 10 s before killing.
  const STOP_GRACE_MS = 8_000;
  let busy = null; // settles when the check in progress is done
  let server = null;
  let stopping = false;
  for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, async () => {
    if (stopping) process.exit(1); // a second signal stops at once
    stopping = true;
    server?.close();
    if (busy) {
      opts.log(`${sig}: finishing the current check before exiting`);
      const finished = await Promise.race([busy.then(() => true), new Promise((r) => setTimeout(r, STOP_GRACE_MS, false))]);
      if (!finished) opts.log(`stopped waiting for the check after ${STOP_GRACE_MS / 1000} s`);
    }
    process.exit(0);
  });
  // /healthz fails once no check has succeeded for three intervals (at least 10 minutes).
  const startedAt = Date.now();
  let lastSuccessAt = 0;
  const staleAfterMs = Math.max(3 * every, 10 * 60_000);

  const port = intEnv("PORT", 8080, { min: 0, max: 65535 });
  const showtimes = createShowtimes(() => cache.odeon ?? null);
  // A sample alert for a real bookable film (a starred one if any), so the test shows the
  // poster and showtimes too. Before the first check there's nothing to show, so it's text.
  const testAlert = async () => {
    if (!opts.webhook) throw Object.assign(new Error("No WEBHOOK_URL is set, so there's nowhere to send alerts"), { code: "NO_WEBHOOK" });
    const snap = latest.snapshot;
    const settings = await readJson(opts.settingsFile, {});
    const watch = effectiveWatch(settings, snap?.films ?? []);
    const bookable = (snap?.films ?? []).filter((f) => snap.dates.has(f.key) && !f.event);
    const soonest = (f) => snap.dates.get(f.key)[0];
    const film = bookable.filter((f) => watch.has(f.key)).sort((a, b) => soonest(a).localeCompare(soonest(b)))[0]
      ?? bookable.sort((a, b) => soonest(a).localeCompare(soonest(b)) || a.title.localeCompare(b.title))[0];
    if (!film) return sendText(opts.webhook, "🔔 Test from Showtime: alerts are reaching this channel.");
    const alert = {
      test: true, key: film.key, siteIds: snap.siteIds, cinema: snap.cinema, title: film.title, watched: watch.has(film.key),
      url: film.url, dates: snap.dates.get(film.key), releaseDate: film.releaseDate, ...alertDetails(film, snap.filmIds.get(film.key)),
    };
    await addShowtimes([alert], showtimes, opts.log);
    // The test must fail visibly, not be set aside like an undeliverable alert.
    await sendAlerts(opts.webhook, [alert], undefined, (a, err) => { throw err; });
  };
  const seats = createSeats(() => cache.odeon ?? null);
  const ratings = new Ratings({ key: opts.tmdb.enabled ? env.MDBLIST_API_KEY : "", cacheFile: env.RATINGS_CACHE_FILE || join(dirname(opts.stateFile), "ratings-cache.json"), log: opts.log });
  const schedule = port && opts.tmdb.enabled && !dryRun ? feed(FDA, parseSchedule, { log: opts.log }) : null;
  const popularity = port && opts.tmdb.enabled && !dryRun ? createPopularity(opts.tmdb, { log: opts.log }) : null;
  const cinemas = port && !dryRun ? await loadVenues(env.CINEMAS_FILE || join(dirname(opts.stateFile), "cinemas.json")) : null;
  const ignored = opts.ignore.map((p) => new RegExp(p, "i"));
  const venues = cinemas && createVenues(cinemas, { log: opts.log, token: env.SHOWTIMES_API_TOKEN, cacheFile: join(dirname(opts.stateFile), "cinemas-cache.json"), isEvent: (title) => ignored.some((re) => re.test(title)) });
  if (env.NEARBY_CINEMAS) opts.log("NEARBY_CINEMAS is no longer used; list other cinemas in CINEMAS_FILE instead");
  const password = env.OWNER_PASSWORD?.trim();
  if (port && !password) opts.log("OWNER_PASSWORD is unset, so anyone who can open the page can change your stars and settings");
  else if (port && password.length < SHORT_PASSWORD) opts.log(`OWNER_PASSWORD is short; use at least ${SHORT_PASSWORD} characters`);
  if (port) server = startServer({
    port, settingsFile: opts.settingsFile, status: () => latest, testAlert, showtimes, seats,
    ratings, tmdb: opts.tmdb, schedule, venues, popularity, log: opts.log,
    allowedHosts: listEnv("ALLOWED_HOSTS"),
    sessions: createSessions(password),
    health: () => healthReport({ startedAt, lastSuccessAt, staleAfterMs }),
  });

  opts.log(`watching ${opts.cinemas.join(", ")} every ${every / 60_000} min${fastWindow && fast < every ? ` (every ${fast / 60_000} min ${env.FAST_CHECK_WINDOW ?? "Tue,Wed 15:00-20:00"})` : ""}${opts.tmdb.enabled ? ", re-release detection on" : ""}${ratings.enabled ? ", review scores on" : ""}${cinemas ? `, showing ${cinemas.venues.length} other cinema${cinemas.venues.length === 1 ? "" : "s"}` : ""}`);
  let reading = null;
  let unidentified = false; // TMDB is asked about a few dozen films at a time
  const readVenues = async () => {
    try {
      const read = await venues.refresh();
      if ((read.length || unidentified) && opts.tmdb.enabled) unidentified = await venues.identify(opts.tmdb, latest.snapshot?.films);
    } catch (err) {
      opts.log(`other cinemas: ${err.message}`);
    }
  };
  const readPopularity = async () => {
    const local = latest.snapshot?.films ?? [];
    const { following = [] } = await readJson(opts.settingsFile, {});
    const away = venues?.imaxProgramme([]).map(({ film }) => film) ?? [];
    await popularity.refresh([...local, ...(venues?.merge(local).elsewhere ?? []), ...following, ...away].map((f) => f.tmdbId));
  };
  for (;;) {
    // Refresh optional sources independently of booking checks and web requests.
    void schedule?.read();
    /** @type {(value?: unknown) => void} */
    let settle = () => {};
    busy = new Promise((r) => { settle = r; });
    try {
      const { snapshot } = await check({ ...opts, cache, catalogueEveryMs, showtimes });
      latest = { snapshot, lastError: null, nextCheckAt: null };
      lastSuccessAt = Date.now();
      await warnings.succeeded();
    } catch (err) {
      // A failed delivery still carries the check's data for the page.
      latest = { ...latest, snapshot: err.snapshot ?? latest.snapshot, lastError: err.message };
      opts.log(`check failed (${warnings.failures + 1} in a row): ${err.message}`);
      await warnings.failed(err);
    }
    settle();
    busy = null;
    // The page's other cinemas, after the check and with a time limit, so a slow site can't hold up the next one.
    if (venues && !reading) {
      reading = readVenues().finally(() => { reading = null; });
      await Promise.race([reading, new Promise((r) => setTimeout(r, 15_000))]);
    }
    if (popularity) void readPopularity().catch((err) => opts.log(`popularity: ${err.message}`));
    const delay = nextDelay(Date.now(), every, fast, fastWindow);
    latest.nextCheckAt = new Date(Date.now() + delay).toISOString();
    await new Promise((r) => setTimeout(r, delay));
  }
}
