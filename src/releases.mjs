// When ODEON releases screenings. ODEON says it publishes the next film week (Friday to
// Thursday) every Tuesday at around 5pm, or Wednesday in a week with a bank holiday.
// This module:
//   - keeps a permanent log of every film and screening date as it first appears, so the
//     real pattern for a cinema can be checked against that (past dates are pruned from
//     state.json, so it can't answer this on its own);
//   - spots a weekly release: many films gaining dates in the same film week at once;
//   - picks the check interval, checking more often in the usual release window.

import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { londonDate } from "./dates.mjs";

const BATCH_MIN_FILMS = 4; // regular films gaining dates in one film week, within BATCH_WINDOW_MS
const BATCH_WINDOW_MS = 3 * 3600_000;
const DAY_MS = 864e5;

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (iso) => Date.parse(`${iso}T00:00:00Z`);

/** The Friday that starts the film week containing `date` (YYYY-MM-DD). */
export function weekStart(date) {
  const t = dayMs(date);
  const back = (new Date(t).getUTCDay() + 2) % 7; // Fri -> 0, Sat -> 1, ... Thu -> 6
  return isoDay(t - back * DAY_MS);
}
export const weekEnd = (start) => isoDay(dayMs(start) + 6 * DAY_MS);

/** Appends events to the JSON Lines log; a failure is logged, never fatal. */
export async function appendReleaseLog(file, events, log = console.log) {
  if (!file || !events.length) return;
  try {
    await mkdir(dirname(file), { recursive: true });
    await appendFile(file, events.map((e) => JSON.stringify(e)).join("\n") + "\n");
  } catch (err) {
    log(`couldn't write the release log: ${err.message}`);
  }
}

/**
 * Tracks which regular films gained dates in each future film week, and returns the weeks
 * awaiting announcement. A week counts once BATCH_MIN_FILMS films gain dates in it
 * within BATCH_WINDOW_MS, which a weekly release does at once and a blockbuster going on
 * sale early doesn't. Keep qualifying weeks ready until the webhook succeeds.
 *
 * @param {object} record           the cinema's state record (keeps `weeks` between checks)
 * @param {Map<string,string[]>} added  film key -> dates first seen in this check
 * @param {number} now
 * @returns {string[]} film-week start dates awaiting delivery
 */
export function releasedWeeks(record, added, now) {
  const today = londonDate(now);
  const weeks = (record.weeks ??= { announced: [], pending: {} });
  weeks.announced = weeks.announced.filter((w) => weekEnd(w) >= today);
  weeks.ready = (weeks.ready ?? []).filter((w) => weekEnd(w) >= today);
  for (const [w, films] of Object.entries(weeks.pending)) {
    for (const [k, at] of Object.entries(films)) if (now - at > BATCH_WINDOW_MS) delete films[k];
    if (!Object.keys(films).length || weekEnd(w) < today) delete weeks.pending[w];
  }
  for (const [k, dates] of added) {
    for (const w of new Set(dates.map(weekStart))) {
      if (weeks.announced.includes(w) || weeks.ready.includes(w)) continue;
      (weeks.pending[w] ??= {})[k] ??= now;
    }
  }
  for (const [w, films] of Object.entries(weeks.pending)) {
    if (Object.keys(films).length < BATCH_MIN_FILMS) continue;
    weeks.ready.push(w);
    delete weeks.pending[w];
  }
  return weeks.ready.sort();
}

const DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

/**
 * "Tue,Wed 15:00-20:00" -> {days:Set, from, to} in minutes past midnight, London time.
 * Empty or "off" turns it off; anything unparseable throws, so a typo is caught at startup.
 */
export function parseWindow(spec) {
  const s = (spec ?? "").trim().toLowerCase();
  if (!s || s === "off") return null;
  const m = /^([a-z,\s]+)\s+(\d{1,2})(?::(\d{2}))?\s*-\s*(\d{1,2})(?::(\d{2}))?$/.exec(s);
  const days = m && m[1].split(/[,\s]+/).filter(Boolean).map((d) => DAYS[d.slice(0, 3)]);
  if (!m || days.some((d) => d === undefined)) throw new Error(`Can't read FAST_CHECK_WINDOW "${spec}"; expected something like "Tue,Wed 15:00-20:00"`);
  const from = Number(m[2]) * 60 + Number(m[3] ?? 0);
  const to = Number(m[4]) * 60 + Number(m[5] ?? 0);
  if (from >= to || to > 24 * 60) throw new Error(`FAST_CHECK_WINDOW "${spec}" must start before it ends, within one day`);
  return { days: new Set(days), from, to };
}

function london(ms) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
  return { day: DAYS[parts.weekday.toLowerCase().slice(0, 3)], minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

export const inWindow = (window, ms) => {
  if (!window) return false;
  const { day, minute } = london(ms);
  return window.days.has(day) && minute >= window.from && minute < window.to;
};

/** Milliseconds until the next check: `fast` inside the window, else `every`, never skipping into the window late. */
export function nextDelay(now, every, fast, window) {
  if (!window || fast >= every) return every;
  if (inWindow(window, now)) return fast;
  // Wake at the window's start rather than up to `every` after it.
  for (let t = now + fast; t < now + every; t += fast) if (inWindow(window, t)) return t - now;
  return every;
}
