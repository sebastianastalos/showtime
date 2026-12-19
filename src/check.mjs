// One check: alerts when a film gets screenings at a watched cinema for the first time.

import { readFile, writeFile, rename } from "node:fs/promises";
import { Odeon, filmUrl } from "./odeon.mjs";
import { sendAlerts, sendText } from "./notify.mjs";

// ODEON lists most films twice under different ids (e.g. standard and accessible
// versions), so a film is identified by its normalised title.
const key = (title) => title.trim().replace(/\s+/g, " ").toLowerCase();

export async function check({ cinemas, ignore = [], stateFile, webhook = "", dryRun = false, log = console.log }) {
  const ignoreRe = ignore.map((p) => new RegExp(p, "i"));
  const state = await readFile(stateFile, "utf8").then(JSON.parse, () => ({ cinemas: {} }));

  const odeon = await Odeon.connect();
  const [sites, films] = await Promise.all([odeon.sites(), odeon.films()]);
  const siteById = new Map(sites.map((s) => [s.id, s]));
  const filmById = new Map(films.map((f) => [f.id, f]));
  const today = new Date().toISOString().slice(0, 10);
  const alerts = [];

  for (const siteId of cinemas) {
    const site = siteById.get(siteId);
    if (!site) throw new Error(`Unknown cinema id "${siteId}". Run \`node src/cinemas.mjs\` to list valid ids.`);
    const cinema = `ODEON ${site.name.text}`;
    const screening = await odeon.screeningDates(siteId);

    const firstRun = !state.cinemas[siteId];
    const seen = (state.cinemas[siteId] ??= { name: cinema, films: {} }).films;

    const current = new Map();
    for (const [filmId, dates] of screening) {
      const film = filmById.get(filmId);
      if (!film) continue; // catalogue lags occasionally; picked up next run
      const k = key(film.title.text);
      const entry = current.get(k) ?? { film, dates: new Set() };
      dates.forEach((d) => entry.dates.add(d));
      current.set(k, entry);
    }

    let fresh = 0;
    const upcoming = [];
    for (const [k, { film, dates }] of current) {
      if (seen[k]) continue;
      const title = film.title.text.trim();
      seen[k] = { title, firstSeen: today };
      fresh++;
      if (ignoreRe.some((re) => re.test(title))) continue;
      if (firstRun) {
        if (film.releaseDate > today) upcoming.push(title);
        continue;
      }
      alerts.push({ cinema, title, url: filmUrl(film), dates: [...dates].sort(), releaseDate: film.releaseDate, runtime: film.runtimeInMinutes });
    }

    log(`${cinema}: ${current.size} films listed, ${fresh} new${firstRun ? " (first run: recorded without alerts)" : ""}`);
    if (firstRun && !dryRun) {
      const already = upcoming.length ? `\nUpcoming releases already bookable: ${upcoming.join(", ")}.` : "";
      await sendText(webhook, `👀 Showtime is now watching **${cinema}** (${current.size} films listed). You'll get a message here when a new film becomes bookable.${already}`);
    }
  }

  if (!dryRun) await sendAlerts(webhook, alerts);
  else for (const a of alerts) log(`[dry run] would alert: ${a.title} @ ${a.cinema} (${a.dates[0]}…) ${a.url}`);
  log(`${alerts.length} alert(s) ${dryRun ? "found" : webhook ? "sent" : "printed (no WEBHOOK_URL)"}`);

  if (!dryRun) {
    await writeFile(`${stateFile}.tmp`, JSON.stringify(state, null, 2) + "\n");
    await rename(`${stateFile}.tmp`, stateFile);
  }
  return alerts;
}
