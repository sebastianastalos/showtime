// UK dates. ODEON's dates are London dates, so "today" must be too: a UTC date is a day
// behind between midnight and 1am in summer.
//
// A cinema's business date runs past midnight: a 00:01 launch screening on Saturday
// belongs to Friday's business date. So screening dates are compared with the business
// date, which only rolls over once the night's last showings have started.
//
// The page loads this file too, as /dates.js, so it must stay free of Node's own modules.

const BUSINESS_DAY_ROLLOVER_HOURS = 6;

const londonFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" });

/** The calendar date in London, as YYYY-MM-DD. */
export const londonDate = (ms = Date.now()) => londonFormat.format(new Date(ms));

const RECENT_DAYS = 7; // a film released this recently may still arrive here
/** The earliest release date still worth listing for a film without screenings. */
export const recentSince = (ms = Date.now()) => londonDate(ms - RECENT_DAYS * 864e5);

const londonHour = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hourCycle: "h23" });

/**
 * The cinema business date in London, as YYYY-MM-DD: yesterday until early morning.
 * It goes by the clock on the wall, not hours elapsed, which differ when the clocks change.
 */
export function businessDate(ms = Date.now()) {
  const date = londonDate(ms);
  if (Number(londonHour.format(new Date(ms))) >= BUSINESS_DAY_ROLLOVER_HOURS) return date;
  return new Date(Date.parse(date) - 864e5).toISOString().slice(0, 10); // the date before, worked out in UTC
}
