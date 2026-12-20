// UK dates. ODEON's dates are London dates, so "today" must be too: a UTC date is a day
// behind between midnight and 1am in summer.
//
// A cinema's business date runs past midnight: a 00:01 launch screening on Saturday
// belongs to Friday's business date. So screening dates are compared with the business
// date, which only rolls over once the night's last showings have started.

const BUSINESS_DAY_ROLLOVER_HOURS = 6;

const londonFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" });

/** The calendar date in London, as YYYY-MM-DD. */
export const londonDate = (ms = Date.now()) => londonFormat.format(new Date(ms));

/** The cinema business date in London, as YYYY-MM-DD: yesterday until early morning. */
export const businessDate = (ms = Date.now()) => londonDate(ms - BUSINESS_DAY_ROLLOVER_HOURS * 3600_000);
