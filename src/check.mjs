// One check: alerts when a film gets screenings at a watched cinema for the first time.
// Films on the watchlist always alert; others alert only while settings.alertAll is on.

import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { Odeon, filmUrl, posterUrl } from "./odeon.mjs";
import { sendAlerts, sendText } from "./notify.mjs";

// ODEON lists most films twice under different ids (e.g. standard and accessible
// versions), so a film is identified by its normalised title.
export const filmKey = (title) => title.trim().replace(/\s+/g, " ").toLowerCase();

export const readJson = (file, fallback) => readFile(file, "utf8").then(JSON.parse, () => fallback);

export async function writeJson(file, data) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(`${file}.tmp`, JSON.stringify(data, null, 2) + "\n");
  await rename(`${file}.tmp`, file);
}

export const DEFAULT_SETTINGS = { watch: [], alertAll: true, showEvents: false };

const CATALOGUE_RETRY_MS = 10 * 60_000; // floor between refreshes forced by an unknown film

/**
 * `cache` persists between checks in --loop mode: the ODEON client (and its token),
 * the catalogue, and the page's film list. Each check then costs one small request per
 * cinema; the catalogue is refetched every `catalogueEveryMs` or when a film it doesn't
 * know gets screenings.
 */
export async function check({
  cinemas,
  ignore = [],
  stateFile,
  settingsFile,
  webhook = "",
  dryRun = false,
  tmdb = null,
  log = console.log,
  cache = {},
  catalogueEveryMs = 30 * 60_000,
}) {
  const ignoreRe = ignore.map((p) => new RegExp(p, "i"));
  const state = await readJson(stateFile, { cinemas: {} });
  const settings = { ...DEFAULT_SETTINGS, ...(settingsFile ? await readJson(settingsFile, {}) : {}) };
  const watch = new Set(settings.watch);

  const odeon = (cache.odeon ??= await Odeon.connect());
  const screeningBySite = new Map();
  for (const siteId of cinemas) screeningBySite.set(siteId, await odeon.screeningDates(siteId));

  const age = Date.now() - (cache.catalogueAt ?? 0);
  const unknown = [...screeningBySite.values()].some((m) => [...m.keys()].some((id) => !cache.filmById?.has(id)));
  const refresh = !cache.catalogue || age > catalogueEveryMs || (unknown && age > CATALOGUE_RETRY_MS);
  if (refresh) {
    const [sites, catalogue] = await Promise.all([odeon.sites(), odeon.get("films")]);
    Object.assign(cache, {
      catalogue,
      catalogueAt: Date.now(),
      siteById: new Map(sites.map((s) => [s.id, s])),
      filmById: new Map(catalogue.films.map((f) => [f.id, f])),
      certById: new Map((catalogue.relatedData?.censorRatings ?? []).map((c) => [c.id, c.classification?.text ?? null])),
    });
  }
  const { catalogue, siteById, filmById, certById } = cache;
  const today = new Date().toISOString().slice(0, 10);
  const alerts = [];
  const cinemaNames = [];
  const datesByKey = new Map(); // union over all watched cinemas, for the UI
  const idsByKey = new Map(); // ODEON film ids behind each title, for showtimes

  for (const siteId of cinemas) {
    const site = siteById.get(siteId);
    if (!site) throw new Error(`Unknown cinema id "${siteId}". Run \`node src/cinemas.mjs\` to list valid ids.`);
    const cinema = `ODEON ${site.name.text}`;
    cinemaNames.push(cinema);
    const screening = screeningBySite.get(siteId);

    const firstRun = !state.cinemas[siteId];
    const seen = (state.cinemas[siteId] ??= { name: cinema, films: {} }).films;

    const current = new Map();
    for (const [filmId, dates] of screening) {
      const film = filmById.get(filmId);
      if (!film) continue; // catalogue lags occasionally; picked up next run
      const k = filmKey(film.title.text);
      const entry = current.get(k) ?? { film, dates: new Set() };
      dates.forEach((d) => entry.dates.add(d));
      current.set(k, entry);
      const all = datesByKey.get(k) ?? new Set();
      dates.forEach((d) => all.add(d));
      datesByKey.set(k, all);
      (idsByKey.get(k) ?? idsByKey.set(k, new Set()).get(k)).add(filmId);
    }

    let fresh = 0;
    const upcoming = [];
    for (const [k, { film, dates }] of current) {
      if (seen[k]) continue;
      const title = film.title.text.trim();
      seen[k] = { title, firstSeen: today };
      fresh++;
      const watched = watch.has(k);
      if (firstRun && !watched) {
        if (film.releaseDate > today && !ignoreRe.some((re) => re.test(title))) upcoming.push(title);
        continue;
      }
      if (!watched && (!settings.alertAll || ignoreRe.some((re) => re.test(title)))) continue;
      alerts.push({ cinema, title, watched, url: filmUrl(film), dates: [...dates].sort(), releaseDate: film.releaseDate, runtime: film.runtimeInMinutes });
    }

    if (refresh || fresh || firstRun) log(`${cinema}: ${current.size} films listed, ${fresh} new${firstRun ? " (first run)" : ""}`);
    if (firstRun && !dryRun) {
      const already = upcoming.length ? `\nUpcoming releases already bookable: ${upcoming.join(", ")}.` : "";
      await sendText(webhook, `👀 Showtime is now watching **${cinema}** (${current.size} films listed). You'll get a message here when a new film becomes bookable.${already}`);
    }
  }

  if (!dryRun) await sendAlerts(webhook, alerts);
  else for (const a of alerts) log(`[dry run] would alert${a.watched ? " (watchlist)" : ""}: ${a.title} @ ${a.cinema} (${a.dates[0]}…) ${a.url}`);
  if (alerts.length || refresh) log(`${alerts.length} alert(s) ${dryRun ? "found" : webhook ? "sent" : "printed (no WEBHOOK_URL)"}`);

  if (!dryRun) await writeJson(stateFile, state);

  // The page's film list only changes with the catalogue; rebuild it (and ask TMDB) then.
  if (refresh || !cache.list) ({ list: cache.list, tmdbError: cache.tmdbError } = await buildList(catalogue, certById, ignoreRe, datesByKey, tmdb));
  const dates = new Map([...datesByKey].map(([k, set]) => [k, [...set].sort()]));
  const filmIds = new Map([...idsByKey].map(([k, set]) => [k, [...set]]));
  return {
    alerts,
    snapshot: { cinema: cinemaNames.join(" · "), siteIds: cinemas, films: cache.list, dates, filmIds, checkedAt: new Date().toISOString(), tmdbError: cache.tmdbError },
  };
}

async function buildList(catalogue, certById, ignoreRe, datesByKey, tmdb) {
  // Catalogue view for the web UI, one entry per title.
  const films = new Map();
  for (const f of catalogue.films) {
    const k = filmKey(f.title.text);
    const cert = certById.get(f.censorRatingId) ?? null;
    const e = films.get(k);
    if (e) {
      if (!e.certificate || / Ire$/.test(e.certificate)) e.certificate = cert ?? e.certificate; // prefer UK classification
      continue;
    }
    films.set(k, {
      key: k,
      title: f.title.text.trim(),
      releaseDate: f.releaseDate,
      runtime: f.runtimeInMinutes || null,
      certificate: cert,
      synopsis: (f.synopsis?.text || f.shortSynopsis?.text || "").trim(), // shortSynopsis is cut mid-sentence
      poster: posterUrl(f),
      trailer: f.trailerUrl || null,
      url: filmUrl(f),
      event: ignoreRe.some((re) => re.test(f.title.text)), // opera, ballet, theatre broadcasts
    });
  }
  const list = [...films.values()];
  let tmdbError = null;
  if (tmdb) {
    // Only titles the page can show: skip long-gone catalogue entries to save lookups.
    const cutoff = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
    ({ failed: tmdbError } = await tmdb.annotate(list.filter((f) => f.releaseDate >= cutoff || datesByKey.has(f.key))));
  }
  return { list, tmdbError };
}
