// One check: alerts when a film gets screenings at a watched cinema for the first time,
// or comes back for a new run after a break. Films on the watchlist always alert; others
// alert only while settings.alertAll is on, which it isn't by default. A starred film whose
// first dates were only a preview gets one more alert when general booking opens.

import { readJson, writeJson } from "./store.mjs";
import { Odeon, filmUrl, posterUrl, ratingIconUrl } from "./odeon.mjs";
import { addShowtimes, isRejected, sendAlerts, sendLastChance, sendText, sendWeek } from "./notify.mjs";
import { appendReleaseLog, releasedWeeks, weekEnd } from "./releases.mjs";
import { createShowtimes } from "./showtimes.mjs";
import { listingId, monitorUK } from "./horizon.mjs";
import { businessDate, londonDate } from "./dates.mjs";
import { filmKey, isIndian } from "./titles.mjs";
import { effectiveWatch, markMatcher } from "./watchlist.mjs";

export { filmKey };

// The JSON store moved to store.mjs; re-exported for existing importers.
export { readJson, writeJson };

// Only starred films get their own alerts unless alertAll is turned on. A saved
// settings.json keeps whatever it says.
export const DEFAULT_SETTINGS = { watch: [], alertAll: false, showEvents: false, showIndian: true, ukAlerts: true };

const NEW_FILM_RETRY_MS = 2 * 60_000; // floor between refreshes forced by a film id not seen before
const CATALOGUE_RETRY_MS = 10 * 60_000; // ... and by one the catalogue still lacked after that
const TMDB_LOOKUPS_PER_CHECK = 40; // shared by both annotation passes
const FRESH_MS = 48 * 3600_000; // how long newly added screening dates count as new on the page
const BBFC = new Set(["U", "PG", "12A", "12", "15", "18", "R18"]); // UK ratings with an official symbol
const SET_ASIDE_MAX = 50; // undeliverable alerts kept for the page
const BASELINE_MAX_UNKNOWN = 0.2; // share of listed films the catalogue may not know when a baseline is taken
const RUN_GAP_MS = 7 * 864e5; // a film listed again after this long without dates is back for a new run
// A run that starts with this many dates or fewer, all before the film's release date, is
// a preview or early access. ODEON lists a film's general release a week at a time, so
// more dates than this means general booking has opened. Counting dates, rather than
// watching for a new film week, keeps a film's weekly extensions from looking like one.
const PREVIEW_MAX_DATES = 2;

/**
 * Which alert, if any, a listed film gets in this check. Pure, so the rules are testable.
 *
 * @param {object} o
 * @param {boolean} o.isNew          never seen at this cinema before
 * @param {boolean} o.newRun         seen before, and listed again after RUN_GAP_MS without dates
 * @param {boolean} o.generalOpened  its run started as a preview and now has general dates
 * @param {boolean} o.matched        bookable while unmatched, and TMDB now matches it to a followed film
 * @param {boolean} o.firstRun       the cinema's first check: the listings are the baseline
 * @param {boolean} o.watched        starred or followed
 * @param {boolean} o.alertAll       settings.alertAll
 * @param {boolean} o.event          an event title (opera, ballet, ...) from config.ignore
 * @param {boolean} o.hidden         a kind of film the page's settings hide
 * @returns {"new"|"back"|"general"|null}
 */
export function shouldAlert({ isNew = false, newRun = false, generalOpened = false, matched = false, firstRun = false, watched = false, alertAll = false, event = false, hidden = false }) {
  const wanted = watched || (alertAll && !event && !hidden);
  if (matched) return "new";
  // A starred film already on sale is worth a message even on the first run.
  if (isNew) return watched || (!firstRun && wanted) ? "new" : null;
  if (newRun) return wanted ? "back" : null;
  if (generalOpened && watched) return "general";
  return null;
}

/** Whether a film was listed in the previous check. */
function wasListed(entry, businessToday) {
  if (!entry) return false;
  if (entry.listedAt != null) return entry.unlistedAt == null;
  return Object.keys(entry.dates ?? {}).some((d) => d >= businessToday); // recorded before runs were tracked
}

/** Whether a film listed again starts a new run. */
function startsNewRun(entry, now, allDatesNew) {
  if (entry.unlistedAt != null) return now - entry.unlistedAt >= RUN_GAP_MS;
  if (entry.listedAt != null) return false; // listed in the previous check
  // Recorded before runs were tracked: a new run if none of its dates are carried over.
  return allDatesNew;
}

/**
 * `cache` persists between checks in --loop mode: the ODEON client (and its token),
 * the catalogue, and the page's film list. Each check then costs one small request per
 * cinema; the catalogue is refetched every `catalogueEveryMs` or when a film it doesn't
 * know gets screenings: soon for a film id not seen before, less often for one that is
 * still missing after that.
 *
 * @param {object} o
 * @param {string[]} o.cinemas  ODEON site ids
 * @param {string[]} [o.ignore]  patterns for titles that are events
 * @param {string} o.stateFile
 * @param {string} [o.settingsFile]
 * @param {string} [o.webhook]
 * @param {boolean} [o.dryRun]
 * @param {import("./tmdb.mjs").Tmdb|null} [o.tmdb]
 * @param {(message: string) => void} [o.log]
 * @param {Record<string, any>} [o.cache]
 * @param {number} [o.catalogueEveryMs]
 * @param {any} [o.showtimes]
 * @param {string} [o.releaseLog]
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
  showtimes = null, // the loop's shared showtimes reader; one-off checks make their own
  releaseLog = "", // JSON Lines file recording when each film and date first appeared
}) {
  const ignoreRe = ignore.map((p) => new RegExp(p, "i"));
  const state = await readJson(stateFile, { cinemas: {} });
  const settings = { ...DEFAULT_SETTINGS, ...(settingsFile ? await readJson(settingsFile, {}) : {}) };

  // A preview must not mark the next real catalogue refresh as already done.
  if (dryRun) cache = { ...cache };
  const odeon = (cache.odeon ??= await Odeon.connect());
  const screeningBySite = new Map();
  for (const siteId of cinemas) {
    const screening = await odeon.screeningDates(siteId);
    // A cinema never lists nothing: this is a glitch, and taken as a baseline it would
    // make every film look new next time.
    if (!screening.size) throw new Error(`ODEON listed no films at cinema ${siteId}, so this check doesn't count`);
    screeningBySite.set(siteId, screening);
  }

  const age = Date.now() - (cache.catalogueAt ?? 0);
  const unknown = new Set([...screeningBySite.values()].flatMap((m) => [...m.keys()].filter((id) => !cache.filmById?.has(id))));
  const unseen = [...unknown].some((id) => !cache.unknownTried?.has(id));
  const refresh = !cache.catalogue || age > catalogueEveryMs || (unseen && age > NEW_FILM_RETRY_MS) || (unknown.size && age > CATALOGUE_RETRY_MS);
  if (refresh) {
    const [sites, catalogue] = await Promise.all([odeon.sites(), odeon.get("films")]);
    Object.assign(cache, {
      catalogue,
      catalogueAt: Date.now(),
      siteById: new Map(sites.map((s) => [s.id, s])),
      filmById: new Map(catalogue.films.map((f) => [f.id, f])),
      certById: new Map((catalogue.relatedData?.censorRatings ?? []).map((c) => [c.id, c.classification?.text ?? null])),
    });
    // Ids the new catalogue still lacks wait for the slower retry.
    cache.unknownTried = new Set([...unknown].filter((id) => !cache.filmById.has(id)));
  }
  const { catalogue, siteById, filmById, certById } = cache;
  // Resolve identities before deciding which films qualify for a starred alert.
  // TMDB lookups (up to TMDB_LOOKUPS_PER_CHECK, a second each) come in two passes: films
  // with screenings now, new ones first, since who they are decides starred alerts; the
  // rest of the page's films once the alerts have gone.
  let annotateLater = [];
  let lookups = 0;
  if (refresh || !cache.list) {
    const screeningKeys = new Set();
    for (const screening of screeningBySite.values()) {
      for (const id of screening.keys()) {
        const f = filmById.get(id);
        if (f) screeningKeys.add(filmKey(f.title.text));
      }
    }
    cache.list = buildList(catalogue, certById, ignoreRe);
    // Only titles the page can show: skip long-gone catalogue entries to save lookups.
    const cutoff = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
    const known = new Set(Object.values(state.cinemas).flatMap((record) => Object.keys(record.films ?? {})));
    const listed = cache.list.filter((f) => screeningKeys.has(f.key)).sort((a, b) => /** @type {any} */ (known.has(a.key)) - /** @type {any} */ (known.has(b.key)));
    annotateLater = cache.list.filter((f) => !screeningKeys.has(f.key) && f.releaseDate >= cutoff);
    ({ failed: cache.tmdbError, lookups } = await annotate(tmdb, listed, { dryRun, budget: TMDB_LOOKUPS_PER_CHECK }));
    if (cache.tmdbError) annotateLater = [];
  }
  const byKey = new Map(cache.list.map((f) => [f.key, f]));
  const following = settings.following ?? [];
  const followed = new Set(following.map((f) => f.tmdbId));
  const identity = new Map(cache.list.map((f) => [f.key, listingId(f, following)]));
  // Starred keys match event and format variants too: "Big Film - Early Access".
  const watch = effectiveWatch(settings, cache.list);
  // Films the owner has chosen not to see. Starring one brings it back.
  const isHidden = (k, title) => !settings.showIndian && !watch.has(k) && isIndian({ title, language: byKey.get(k)?.language });
  // Booked marks, matched like stars: a booked film needs no final-week reminder.
  const markOf = markMatcher(settings);
  const booked = (k) => markOf({ ...(byKey.get(k) ?? { key: k }), tmdbId: identity.get(k) })?.state === "booked";
  const now = Date.now();
  const today = londonDate(now);
  // Screening dates roll over later: a 00:01 showing still belongs to yesterday's business date.
  const businessToday = businessDate(now);
  // Keep retry data independent of the current catalogue. A restart or a missed
  // poll shouldn't erase a pending alert. Drop it once its last date has passed.
  const alerts = (state.pendingAlerts ?? []).filter((a) => cinemas.includes(a.siteIds[0]) && a.dates.at(-1) >= businessToday);
  // "Final week" messages waiting to be sent, kept the same way.
  const lastChance = (state.pendingLastChance ?? []).filter((f) => cinemas.includes(f.siteId) && f.last >= businessToday);
  const cinemaNames = [];
  const datesByKey = new Map(); // union over all watched cinemas, for the UI
  const idsByKey = new Map(); // ODEON film ids behind each title, for showtimes
  const freshByKey = new Map(); // screening dates first seen in the last FRESH_MS
  const saleSince = new Map(); // earliest observation across all currently advertised dates and sites
  const releaseEvents = [];
  const weekReleases = [];

  for (const siteId of cinemas) {
    const site = siteById.get(siteId);
    if (!site) throw new Error(`Unknown cinema id "${siteId}". Run \`node src/cinemas.mjs\` to list valid ids.`);
    const cinema = `ODEON ${site.name.text}`;
    cinemaNames.push(cinema);
    const screening = screeningBySite.get(siteId);

    const firstRun = !state.cinemas[siteId];
    const record = (state.cinemas[siteId] ??= { name: cinema, films: {} });
    const seen = record.films;
    // Date tracking began after this cinema's first run: what is listed right now is the
    // baseline, and every film seen so far starts tracking (so a later return counts as new).
    const startTracking = firstRun || !record.datesTracked;
    if (startTracking) {
      for (const entry of Object.values(seen)) entry.dates ??= {};
      record.datesTracked = true;
    }
    for (const entry of Object.values(seen)) for (const d of Object.keys(entry.dates ?? {})) if (d < businessToday) delete entry.dates[d];

    const current = new Map();
    // ODEON film id -> title key, so a retitled listing ("Big Film" -> "Big Film (2D)")
    // keeps its record instead of alerting as a new film.
    const keyById = (record.ids ??= {});
    for (const [filmId, dates] of screening) {
      const film = filmById.get(filmId);
      if (!film) continue; // catalogue lags occasionally; picked up next run
      const k = filmKey(film.title.text);
      const before = keyById[filmId];
      if (before && before !== k && seen[before] && !seen[k]) {
        seen[k] = { ...structuredClone(seen[before]), title: film.title.text.trim() };
        log(`${cinema}: "${seen[before].title ?? before}" is now listed as "${seen[k].title}"`);
      }
      keyById[filmId] = k;
      const entry = current.get(k) ?? { film, dates: new Set() };
      dates.forEach((d) => entry.dates.add(d));
      current.set(k, entry);
      const all = datesByKey.get(k) ?? new Set();
      dates.forEach((d) => all.add(d));
      datesByKey.set(k, all);
      (idsByKey.get(k) ?? idsByKey.set(k, new Set()).get(k)).add(filmId);
    }
    // Everything listed now becomes the baseline, so it must be the whole programme: films
    // the catalogue doesn't know yet would all alert as new once it does.
    const unknownIds = [...screening.keys()].filter((id) => !filmById.has(id)).length;
    if (startTracking && (!current.size || unknownIds > screening.size * BASELINE_MAX_UNKNOWN)) {
      throw new Error(`${cinema}: the catalogue doesn't know ${unknownIds} of ${screening.size} listed films, so no baseline was recorded`);
    }

    // When each screening date first appeared, so the page can mark newly added screenings.
    // 0 means it was already there when tracking began.
    const added = new Map(); // film key -> dates that appeared in this check
    for (const [k, { film, dates }] of current) {
      const firstSeen = seen[k] ? (seen[k].dates ??= {}) : {};
      for (const d of dates) {
        if (!(d in firstSeen)) {
          firstSeen[d] = startTracking ? 0 : now;
          if (!startTracking) (added.get(k) ?? added.set(k, []).get(k)).push(d);
        }
        saleSince.set(k, Math.min(saleSince.get(k) ?? now, firstSeen[d]));
        if (firstSeen[d] && now - firstSeen[d] < FRESH_MS) (freshByKey.get(k) ?? freshByKey.set(k, new Set()).get(k)).add(d);
      }
      current.get(k).firstSeen = firstSeen;
      if (added.has(k)) {
        const title = film.title.text.trim();
        releaseEvents.push({ at: new Date(now).toISOString(), site: siteId, key: k, title, newFilm: !seen[k], event: ignoreRe.some((re) => re.test(title)), dates: added.get(k).sort() });
      }
    }

    // A weekly release: many regular films, mostly ones already showing, gaining dates in
    // the coming film week at once. Run fields aren't updated until after this.
    const regular = new Map([...added].filter(([k]) => !ignoreRe.some((re) => re.test(current.get(k).film.title.text))));
    const showing = new Set([...current.keys()].filter((k) => wasListed(seen[k], businessToday)));
    for (const start of releasedWeeks(record, regular, now, { showing })) {
      const end = weekEnd(start);
      const inWeek = [...current].filter(([k, { film, dates }]) => !ignoreRe.some((re) => re.test(film.title.text)) && !isHidden(k, film.title.text) && [...dates].some((d) => d >= start && d <= end));
      weekReleases.push({
        siteId,
        cinema,
        start,
        end,
        total: inWeek.length,
        alertAll: settings.alertAll,
        starred: inWeek
          .filter(([k]) => watch.has(k))
          .map(([, { film, dates }]) => ({ title: film.title.text.trim(), url: filmUrl(film), days: [...dates].filter((d) => d >= start && d <= end).length }))
          .sort((a, b) => a.title.localeCompare(b.title)),
      });
      // The release leaves out starred films that are showing now: their final week has
      // begun. Once per run; a film marked Booked doesn't need telling.
      for (const [k, { film, dates }] of current) {
        const title = film.title.text.trim();
        const last = [...dates].sort().at(-1);
        if (!watch.has(k) || !showing.has(k) || last >= start || seen[k].lastChance || booked(k)) continue;
        if (ignoreRe.some((re) => re.test(title))) continue; // an event's one date isn't a run ending
        seen[k].lastChance = start;
        lastChance.push({ siteId, cinema, start, key: k, title, url: filmUrl(film), last });
      }
    }

    let fresh = 0;
    const upcoming = [];
    for (const [k, { film, dates, firstSeen }] of current) {
      const id = identity.get(k);
      const watched = watch.has(k);
      const previous = seen[k];
      const title = film.title.text.trim();
      const event = ignoreRe.some((re) => re.test(title));
      // Cancelled dates remain in firstSeen for deduplication, but only dates
      // ODEON still advertises determine whether this is a new run.
      const newRun = Boolean(previous) && !startTracking && startsNewRun(previous, now, added.get(k)?.length === dates.size);
      const generalOpened = Boolean(previous?.limited) && !newRun && !startTracking && dates.size > PREVIEW_MAX_DATES;
      const matched = Boolean(previous?.awaitingMatch && id && followed.has(id));
      const kind = shouldAlert({ isNew: !previous, newRun, generalOpened, matched, firstRun, watched, alertAll: settings.alertAll, event, hidden: isHidden(k, title) });

      let entry = previous;
      if (!previous || newRun) {
        entry = seen[k] = { title, firstSeen: today, dates: firstSeen };
        fresh++;
        // At the baseline a film may be anywhere in its run, so only a later start counts.
        const release = film.releaseDate?.slice(0, 10);
        if (!startTracking && dates.size <= PREVIEW_MAX_DATES && !(release && [...dates].some((d) => d >= release))) entry.limited = true;
        // Not announced and not yet identified: announce it if TMDB later matches it to a followed film.
        if (!kind && !id && followed.size && !watched) entry.awaitingMatch = true;
      } else {
        entry.dates = firstSeen;
        if (generalOpened) delete entry.limited; // once per run, starred or not
        // Identified since: either it is followed and announced now, or it never will be.
        if (entry.awaitingMatch && id) delete entry.awaitingMatch;
      }
      entry.listedAt = now;
      entry.lastDate = [...dates].sort().at(-1); // kept once the run ends, for the page's Past group
      delete entry.unlistedAt;

      if (firstRun && !watched && !previous && film.releaseDate > today && !event) upcoming.push(title);
      if (!kind) continue;
      alerts.push({ key: k, siteIds: [siteId], cinema, title, watched, kind, url: filmUrl(film), dates: [...dates].sort(), releaseDate: film.releaseDate, runtime: film.runtimeInMinutes });
    }
    // Films no longer listed start counting towards a new run. Films recorded before runs
    // were tracked have no listedAt and keep the old rule.
    for (const [k, entry] of Object.entries(seen)) {
      if (!current.has(k) && entry.listedAt != null) entry.unlistedAt ??= now;
    }

    const addedCount = [...added.values()].reduce((n, d) => n + d.length, 0);
    if (refresh || fresh || firstRun || addedCount)
      log(`${cinema}: ${current.size} films listed, ${fresh} new${addedCount ? `, ${addedCount} new date(s) for ${added.size} film(s)` : ""}${firstRun ? " (first run)" : ""}`);
    if (firstRun && !dryRun) {
      const already = upcoming.length ? `\nUpcoming releases already bookable: ${upcoming.join(", ")}.` : "";
      const which = settings.alertAll ? "a new film" : "a film you've starred";
      record.welcome = `👀 Showtime is now watching **${cinema}** (${current.size} films listed). You'll get a message here when ${which} becomes bookable.${already}`;
    }
  }

  const filmIds = new Map([...idsByKey].map(([k, set]) => [k, [...set]]));

  // A failed delivery must not hold up the weekly and UK messages or the page's data:
  // it is recorded, the rest of the check runs, and only then is it rethrown.
  let failure = null;
  const delivery = deliveryLog(state, now);
  if (!dryRun) {
    if (alerts.length) {
      for (const a of alerts) {
        if (!a.filmIds) Object.assign(a, alertDetails(byKey.get(a.key), filmIds.get(a.key)));
      }
    }
    // Commit discovery and pending deliveries together. Checkpoint each accepted
    // message before attempting another, including when Discord reorders alerts.
    state.pendingAlerts = alerts;
    state.pendingLastChance = lastChance;
    state.setAside = (state.setAside ?? []).filter((a) => a.dates.at(-1) >= businessToday);
    await writeJson(stateFile, state);
    await appendReleaseLog(releaseLog, releaseEvents, log);
    try {
      for (const siteId of cinemas) {
        const record = state.cinemas[siteId];
        if (!record.welcome) continue;
        try {
          await sendText(webhook, record.welcome);
          delivery.ok();
        } catch (err) {
          if (!isRejected(err)) throw err;
          delivery.failed(err, "welcome");
          log(`the webhook rejected the welcome message, so it is skipped: ${err.message}`);
        }
        delete record.welcome;
        await writeJson(stateFile, state);
      }
      const pending = new Set(alerts);
      const rejected = new Set();
      await addShowtimes(alerts, showtimes ?? createShowtimes(() => odeon), log);
      await sendAlerts(webhook, alerts, async (batch) => {
        for (const a of batch) pending.delete(a);
        if (batch.some((a) => !rejected.has(a))) delivery.ok();
        // Showtimes are fetched afresh on retry, never replayed from disk.
        state.pendingAlerts = Array.from(pending, ({ days, ...alert }) => alert);
        await writeJson(stateFile, state);
      }, async (a, err) => {
        // Even as one line of plain text: retrying it would only block later alerts.
        rejected.add(a);
        log(`the webhook rejected the alert for ${a.title} in every form, so it is set aside: ${err.message}`);
        const { days, posters, ...alert } = a;
        state.setAside = [...state.setAside, { ...alert, reason: err.message, at: new Date(now).toISOString() }].slice(-SET_ASIDE_MAX);
        delivery.failed(err, "alert", a.title);
      });
    } catch (err) {
      failure = err;
      delivery.failed(err, "alerts");
      log(`couldn't send alerts, will retry: ${err.message}`);
    }
  } else {
    for (const a of alerts) log(`[dry run] would alert${a.watched ? " (watchlist)" : ""}: ${a.title} @ ${a.cinema} (${a.dates[0]}…) ${a.url}`);
  }
  if (alerts.length || refresh) log(`${alerts.length} alert(s) ${dryRun ? "found" : webhook ? "sent" : "printed (no WEBHOOK_URL)"}`);
  for (const w of weekReleases) {
    log(`${w.cinema}: times for ${w.start} to ${w.end} are out (${w.total} films, ${w.starred.length} starred)`);
    if (dryRun) continue;
    try {
      await sendWeek(webhook, w);
      delivery.ok();
    } catch (err) {
      delivery.failed(err, "weekly");
      if (!isRejected(err)) {
        log(`couldn't send the weekly release message, will retry: ${err.message}`);
        continue;
      }
      log(`the webhook rejected the weekly release message for ${w.start}, so it is skipped: ${err.message}`);
    }
    const weeks = state.cinemas[w.siteId].weeks;
    weeks.ready = weeks.ready.filter((start) => start !== w.start);
    weeks.announced.push(w.start);
    await writeJson(stateFile, state);
  }

  // After the weekly message it belongs to. A film unstarred or booked since it was queued is
  // dropped; one that can't be sent now waits for the next check, like the weekly message.
  if (dryRun) {
    for (const f of lastChance) log(`[dry run] would send final week: ${f.title} @ ${f.cinema} (last ${f.last})`);
  } else if (lastChance.length) {
    const reader = showtimes ?? createShowtimes(() => odeon);
    for (const siteId of cinemas) {
      const due = lastChance.filter((f) => f.siteId === siteId);
      const send = due.filter((f) => watch.has(f.key) && !booked(f.key));
      if (!due.length) continue;
      for (const f of send) {
        try {
          const { days } = await reader(filmIds.get(f.key) ?? [], [f.last], [siteId]);
          f.lastAt = days.find((d) => d.date === f.last)?.showtimes.map((s) => s.startsAt).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? null;
        } catch (err) {
          log(`showtimes for the final week of ${f.title} failed: ${err.message}`);
        }
      }
      try {
        if (send.length) {
          log(`${send[0].cinema}: final week for ${send.map((f) => f.title).join(", ")}`);
          await sendLastChance(webhook, { cinema: send[0].cinema, films: send });
          delivery.ok();
        }
      } catch (err) {
        delivery.failed(err, "last chance");
        if (!isRejected(err)) {
          log(`couldn't send the final week message, will retry: ${err.message}`);
          continue;
        }
        log(`the webhook rejected the final week message, so it is skipped: ${err.message}`);
      }
      state.pendingLastChance = state.pendingLastChance.filter((f) => !due.includes(f));
      await writeJson(stateFile, state);
    }
  }

  const localIds = new Set([...datesByKey.keys()].map((k) => identity.get(k)));
  if (!dryRun && tmdb?.enabled && (following.length || state.uk)) {
    const awaiting = following.filter((f) => !localIds.has(f.tmdbId));
    if (await monitorUK(tmdb, awaiting, state, now, log, settings.ukAlerts)) await writeJson(stateFile, state);
    for (const f of awaiting) {
      const entry = state.uk[f.tmdbId];
      if (!entry?.pending || entry.pending < today) continue;
      try {
        await sendText(webhook, `⭐ TMDB lists a UK cinema date for ${f.title} on ${entry.pending}. No local screenings yet. I'll keep checking ODEON.`);
        delivery.ok();
      } catch (err) {
        delivery.failed(err, "uk", f.title);
        if (!isRejected(err)) {
          log(`Couldn't send UK date alert, will retry: ${err.message}`);
          continue;
        }
        log(`the webhook rejected the UK date alert for ${f.title}, so it is skipped: ${err.message}`);
      }
      delete entry.pending;
      await writeJson(stateFile, state);
    }
  }
  if (annotateLater.length) {
    ({ failed: cache.tmdbError } = await annotate(tmdb, annotateLater, { dryRun, budget: TMDB_LOOKUPS_PER_CHECK - lookups }));
  }

  const ukDates = Object.fromEntries(Object.entries(state.uk ?? {}).map(([id, record]) => [id, record.dates?.find((d) => d >= today)]));
  const dates = new Map([...datesByKey].map(([k, set]) => [k, [...set].sort()]));
  const freshDates = new Map([...freshByKey].map(([k, set]) => [k, [...set].sort()]));
  // The last date each film was listed for. Records from before lastDate was kept guess it
  // from when the film stopped being listed.
  const lastShown = new Map();
  for (const siteId of cinemas) {
    for (const [k, entry] of Object.entries(state.cinemas[siteId]?.films ?? {})) {
      const last = entry.lastDate ?? (entry.unlistedAt != null ? londonDate(entry.unlistedAt - 864e5) : null);
      if (last && !(lastShown.get(k) >= last)) lastShown.set(k, last);
    }
  }
  if (!dryRun && delivery.changed) await writeJson(stateFile, state);
  const snapshot = {
    cinema: cinemaNames.join(", "), siteIds: cinemas, films: cache.list, dates, freshDates, saleSince, filmIds, ukDates, lastShown,
    checkedAt: new Date().toISOString(), tmdbError: cache.tmdbError, deliveryError: state.deliveryError ?? null,
  };
  // Still a failed check, but the page gets this check's data.
  if (failure) throw Object.assign(failure, { snapshot });
  return { alerts, snapshot };
}

/**
 * Records webhook outcomes in state.deliveryError for the page: the latest failure, with
 * its time, HTTP status and what it was for; `setAside` names what was given up on; and
 * `resolvedAt` is set once a later message gets through.
 */
function deliveryLog(state, now) {
  const log = {
    changed: false,
    ok() {
      const error = state.deliveryError;
      if (!error || error.resolvedAt) return;
      error.resolvedAt = new Date().toISOString();
      log.changed = true;
    },
    failed(err, what, title) {
      const previous = state.deliveryError;
      const setAside = isRejected(err) && title ? [title] : [];
      // Keep naming earlier set-aside items until the webhook recovers.
      if (previous && !previous.resolvedAt) setAside.unshift(...(previous.setAside ?? []).filter((t) => !setAside.includes(t)));
      state.deliveryError = {
        at: new Date(now).toISOString(), status: err.status ?? null, message: err.message, what,
        setAside: setAside.slice(-SET_ASIDE_MAX), resolvedAt: null,
      };
      log.changed = true;
    },
  };
  return log;
}

/** What an alert shows beyond the basics: certificate, poster (ODEON's, else TMDB's) and the ids for showtimes. */
export function alertDetails(film, filmIds = []) {
  if (!film) return { filmIds, posters: [] };
  const posters = [film.poster, film.tmdbPoster && `https://image.tmdb.org/t/p/w342${film.tmdbPoster}`].filter(Boolean);
  return { filmIds, posters, certificate: film.certificate, runtime: film.runtime };
}

/** TMDB annotations for some of the page's films; never throws. */
async function annotate(tmdb, films, options) {
  if (!tmdb) return { failed: null, lookups: 0 };
  try {
    const { failed = null, lookups = 0 } = await tmdb.annotate(films, options);
    return { failed, lookups };
  } catch (err) {
    // An inaccessible metadata cache mustn't prevent ticket alerts.
    return { failed: err.message, lookups: 0 };
  }
}

function buildList(catalogue, certById, ignoreRe) {
  // Catalogue view for the web UI, one entry per title.
  const films = new Map();
  for (const f of catalogue.films) {
    const k = filmKey(f.title.text);
    const cert = certById.get(f.censorRatingId) ?? null;
    const certIcon = BBFC.has(cert) ? ratingIconUrl(f.censorRatingId) : null;
    const e = films.get(k);
    if (e) {
      // Prefer the UK classification when one of the title's entries is Irish.
      if (cert && (!e.certificate || (!e.certIcon && certIcon))) Object.assign(e, { certificate: cert, certIcon });
      continue;
    }
    films.set(k, {
      key: k,
      title: f.title.text.trim(),
      releaseDate: f.releaseDate,
      runtime: f.runtimeInMinutes || null,
      certificate: cert,
      certIcon,
      synopsis: (f.synopsis?.text || f.shortSynopsis?.text || "").trim(), // shortSynopsis is cut mid-sentence
      poster: posterUrl(f),
      trailer: f.trailerUrl || null,
      url: filmUrl(f),
      event: ignoreRe.some((re) => re.test(f.title.text)), // opera, ballet, theatre broadcasts
    });
  }
  return [...films.values()];
}
