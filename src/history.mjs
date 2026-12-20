// Infer patterns from the cinema's own release log, never from national dates.
// Only dates already in the log count. Missing history produces no prediction.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { releasedWeeks } from "./releases.mjs";
import { titleKey } from "./sources.mjs";

const DAY = 86_400_000;
const local = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function weeklyPattern(drops) {
  const recent = drops.slice(-12);
  if (recent.length < 4) return null;
  const days = new Map();
  for (const time of recent) {
    const { weekday, hour, minute } = Object.fromEntries(local.formatToParts(time).map((p) => [p.type, p.value]));
    const times = days.get(weekday) ?? [];
    times.push(60 * Number(hour) + Number(minute));
    days.set(weekday, times);
  }
  const [weekday, times] = [...days].sort((a, b) => b[1].length - a[1].length)[0];
  if (times.length <= recent.length / 2) return null;
  times.sort((a, b) => a - b);
  const middle = Math.floor(times.length / 2);
  const median = Math.round((times[middle] + times[Math.floor((times.length - 1) / 2)]) / 2);
  const pad = (n) => String(n).padStart(2, "0");
  return { weekday, count: times.length, total: recent.length, time: `${pad(Math.floor(median / 60))}:${pad(median % 60)}` };
}

export async function analyseHistory(lines, site, now = Date.now()) {
  const today = new Date(now);
  const months = new Map();
  for (let i = 0; i < 3; i++) {
    const m = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + i, 1));
    months.set(m.getUTCMonth() + 1, m.toISOString().slice(0, 7));
  }
  const seasons = new Map();
  const alreadyScheduled = new Set();
  const record = {};
  const drops = [];
  for await (const line of lines) {
    let e;
    try { e = JSON.parse(line); } catch { continue; } // tolerate an incomplete last line
    if (e?.site !== site || e.event || typeof e.title !== "string" || !Array.isArray(e.dates)) continue;
    const at = Date.parse(e.at);
    if (!Number.isFinite(at) || at > now || at < now - 5 * 366 * DAY) continue;
    const dates = e.dates.filter((d) => typeof d === "string" && /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)));
    const key = titleKey(e.title);
    if (!key) continue;
    // Replay the same four-film / three-hour rule as the weekly alert, which ignores
    // long-range advance sales and late additions after a film week started. The log
    // doesn't say which films were already showing, so that part of the rule is skipped.
    if (now - at <= 26 * 7 * DAY) {
      const weeks = releasedWeeks(record, new Map([[key, dates]]), at);
      for (const start of weeks) {
        const ahead = Date.parse(start) - at;
        if (ahead >= 0 && ahead <= 7 * DAY) drops.push(at);
        record.weeks.announced.push(start);
      }
      record.weeks.ready = [];
    }
    for (const date of dates) {
      const month = months.get(Number(date.slice(5, 7)));
      if (!month) continue;
      const id = month + "|" + key;
      if (date.slice(0, 7) === month) alreadyScheduled.add(id);
      if (date.slice(0, 7) >= month || Date.parse(date) >= now) continue;
      const item = seasons.get(id) ?? { month, title: e.title, years: new Set() };
      item.years.add(date.slice(0, 4));
      seasons.set(id, item);
    }
  }
  for (const id of alreadyScheduled) seasons.delete(id);
  const seasonal = [...seasons.values()].filter((s) => s.years.size >= 2)
    .sort((a, b) => a.month.localeCompare(b.month) || b.years.size - a.years.size)
    .map((s) => ({ ...s, years: [...s.years].sort() }));
  return { weekly: weeklyPattern(drops), seasonal };
}

export function historyReader(path, site, log = console.log) {
  let expires = 0;
  let cached;
  return () => {
    if (Date.now() >= expires) {
      expires = Date.now() + 3600_000;
      cached = analyseHistory(createInterface({ input: createReadStream(path), crlfDelay: Infinity }), site)
        .catch((err) => {
          if (err.code !== "ENOENT") log(`Couldn't read screening history: ${err.message}`);
          return null;
        });
    }
    return cached;
  };
}
