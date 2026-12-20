// Public programme pages are optional evidence. They never supply ODEON dates,
// film IDs or booking URLs. Fetch on a separate schedule from the ticket poll.
export const FDA = "https://filmdistributorsassociation.com/release-schedule/all-future-releases/";
const HOUR = 3_600_000;
const MAX_BODY_BYTES = 2 * 1024 * 1024; // a programme page is a few hundred KB

/** The response body as text, refusing one larger than `max` bytes. */
export async function readCapped(response, max = MAX_BODY_BYTES) {
  if (Number(response.headers.get("content-length")) > max) {
    await response.body?.cancel();
    throw new Error(`response larger than ${max} bytes`);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > max) throw new Error(`response larger than ${max} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function feed(url, parse, { log = console.log, interval = 12 * HOUR } = {}) {
  let next = 0;
  let pending;
  /** @type {{rows: any[], unavailable?: boolean, stale?: boolean, checkedAt?: number}} */
  let data = { rows: [], unavailable: true };
  async function refresh() {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(12_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const rows = parse(await readCapped(response));
      if (!rows.length) throw new Error("no programme entries found");
      data = { rows, checkedAt: Date.now() };
      next = Date.now() + interval;
    } catch (err) {
      log(`Programme unavailable at ${new URL(url).hostname}: ${err.message}`);
      next = Date.now() + HOUR;
      if (Date.now() - data.checkedAt < 24 * HOUR) data = { ...data, stale: true };
      else data = { rows: [], unavailable: true };
    }
    return data;
  }
  return {
    get current() { return data; },
    read() {
      if (Date.now() < next) return Promise.resolve(data);
      return pending ??= refresh().finally(() => { pending = null; });
    },
  };
}

const entities = { amp: "&", quot: '"', apos: "'", rsquo: "’", ndash: "–", nbsp: " ", eacute: "é" };
export function plain(html) {
  return html.replace(/<[^>]*>/g, "").replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (full, entity) => {
    if (!entity.startsWith("#")) return Object.hasOwn(entities, entity) ? entities[entity] : full;
    const n = Number(entity.slice(1).replace(/^x/i, "0x"));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
  }).replace(/\s+/g, " ").trim();
}

export function titleKey(title) {
  return title.normalize("NFKD").toLowerCase().replace(/\p{M}|['’]/gu, "")
    .replaceAll("&", " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

// Other cinemas near you, configured in NEARBY_CINEMAS rather than in code:
//   "Name | programme page | film page prefix; Name | programme page | film page prefix"
// A venue's films are the links in its programme page's headings that start with the
// film page prefix. No booking links, other hosts or inferred dates.
export function parseNearby(spec) {
  return (spec ?? "").split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
    const [name, url, prefix] = part.split("|").map((v) => v.trim());
    const valid = (u) => { try { return ["http:", "https:"].includes(new URL(u).protocol); } catch { return false; } };
    if (!name || !valid(url) || !valid(prefix)) throw new Error(`Can't read NEARBY_CINEMAS entry "${part}"; expected "Name | programme URL | film page prefix"`);
    return { name, url, prefix };
  });
}

// "https://www.x/" and "https://x/" are the same site; compared case-insensitively.
const comparable = (url) => url.replace(/^(https?:\/\/)www\./i, "$1").toLowerCase();

export function parseProgramme(html, prefix) {
  const want = comparable(prefix);
  // Every repeated class stops at the next "<", so each run of characters is scanned a
  // bounded number of times and crafted markup can't make matching quadratic.
  const pattern = /<h[1-6]\b[^<>]*>\s*<a\b([^<>]*)>([^<]+)/gi;
  return [...html.matchAll(pattern)]
    .map(([, attrs, name]) => ({ url: [...attrs.matchAll(/href="([^"]+)"/gi)].at(-1)?.[1], name }))
    .filter(({ url }) => url)
    .map(({ url, name }) => ({ url: plain(url), title: plain(name) }))
    .filter(({ url, title }) => {
      const link = comparable(url);
      const rest = link.slice(want.length);
      return title && link.startsWith(want) && rest && !/[?#]/.test(rest); // a film page, not the listing itself
    });
}

/** @param {{name:string,url:string,prefix:string}[]} venues  @param {{area?:string, log?:(message: string) => void}} o */
export function nearbyProgrammes(venues, { area, log } = {}) {
  /** @type {[string, ReturnType<typeof feed>][]} */
  const sources = venues.map(({ name, url, prefix }) => [name, feed(url, (html) => parseProgramme(html, prefix), { log, interval: 6 * HOUR })]);
  return {
    refresh() { return Promise.all(sources.map(([, source]) => source.read())); },
    listings() {
      const titles = new Map();
      const missing = [];
      for (const [name, source] of sources) {
        const { rows, stale, unavailable } = source.current;
        if (unavailable) missing.push(name);
        for (const { title, url } of rows) {
          const key = titleKey(title);
          if (!key) continue;
          const item = titles.get(key) ?? { title, venues: [] };
          if (!item.venues.some((v) => v.url === url)) item.venues.push({ name, url, stale });
          titles.set(key, item);
        }
      }
      return { area: area || null, missing, titles: [...titles.values()].sort((a, b) => a.title.localeCompare(b.title)) };
    },
  };
}

export function parseSchedule(html) {
  const rows = [];
  let date;
  for (const block of html.split(/<div class="(?=(?:release-date-row|film-summary-row)")/).slice(1)) {
    if (block.startsWith("release-date-row")) {
      const raw = block.match(/<p>\s*\w+ (\d{1,2} [A-Za-z]+ \d{4})\s*<\/p>/)?.[1];
      const time = Date.parse(raw + " 12:00 UTC");
      date = Number.isFinite(time) && raw ? new Date(time).toISOString().slice(0, 10) : null;
      continue;
    }
    const heading = block.match(/<h4 class="film-title">([^<]+)<\/h4>/)?.[1];
    if (!date || !heading) continue;
    const label = plain(heading);
    const dist = block.split('<div class="distributor">')[1]?.split("</div>")[0] ?? "";
    const distributor = plain(dist.match(/alt="([^"]+)"/)?.[1] ?? dist).replace(/ Logo$/i, "");
    const age = Number(label.match(/\b(\d{1,3})(?:st|nd|rd|th) anniversary/i)?.[1]);
    const returning = Boolean(age || /\b(?:re[- ]?(?:issue|release)|restor(?:ed|ation)|remaster(?:ed)?)\b/i.test(label));
    const title = label.replace(/\s*\([^)]*(?:anniversary|4k|re-?issue|re-?release|restor|remaster)[^)]*\)\s*$/i, "").trim();
    rows.push({ title, label, date, distributor, returning, age: age || null, year: age ? Number(date.slice(0, 4)) - age : null });
  }
  return rows;
}

// Index once per catalogue, retaining different editions of the same title.
export function scheduleMatcher(rows) {
  const byTitle = new Map();
  for (const row of rows) {
    const key = titleKey(row.title);
    if (!byTitle.has(key)) byTitle.set(key, []);
    byTitle.get(key).push(row);
  }
  return (film) => {
    if (!film.title || !rows.length) return;
    // A title alone can't distinguish a reissue from a remake.
    const candidates = byTitle.get(titleKey(film.title)) ?? [];
    const direct = candidates.find((row) =>
      row.year ? film.originalYear === row.year : row.date === (film.ukDate ?? film.releaseDate));
    if (direct) return direct;
    // A December anniversary can be programmed in January (and vice versa).
    // Require the same milestone close to the date, never just a nearby year.
    return candidates.find((row) => {
      if (!row.age || !film.originalYear || Math.abs(film.originalYear - row.year) !== 1) return false;
      const date = film.anniversary === row.age ? film.anniversaryDate :
        film.originalDate && (film.originalYear + row.age) + film.originalDate.slice(4);
      return date && Math.abs(Date.parse(date) - Date.parse(row.date)) <= 60 * 864e5;
    });
  };
}

export function withSchedule(result, schedule, today) {
  const rows = schedule.rows.filter((r) => r.date >= today);
  const match = scheduleMatcher(rows);
  const attached = new Set();
  const films = result.films.map((film) => {
    const distribution = match(film);
    if (!distribution) return film;
    attached.add(distribution);
    return { ...film, distribution };
  });
  const returns = rows.filter((r) => r.returning && !attached.has(r));
  return { ...result, films, returns, scheduleUnavailable: schedule.unavailable, scheduleStale: schedule.stale };
}
