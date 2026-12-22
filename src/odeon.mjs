// Minimal client for the Vista API behind odeon.co.uk.
// Approach borrowed from https://github.com/andycroll/odeon_uk.

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

const PAGE_URL = "https://www.odeon.co.uk/my-account/"; // only page not behind the queue-it redirect
const API = "https://vwc.odeon.co.uk/WSVistaWebClient/ocapi/v1/";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36";

// The site embeds a public guest JWT in window.initialData on every page.
// Cloudflare rejects Node's own HTTP client on its TLS fingerprint, so the page is
// fetched with curl. Set CURL_BIN to a curl-impersonate wrapper (e.g. curl_chrome150)
// where plain curl is blocked too; wrappers send their own browser headers.
export async function guestToken() {
  const bin = process.env.CURL_BIN || "curl";
  const headers = process.env.CURL_BIN ? [] : ["-A", UA, "-H", "Accept: text/html", "-H", "Accept-Language: en-GB,en;q=0.9"];
  const { stdout } = await execFileP(bin, ["-sS", "--max-time", "30", ...headers, "-w", "\n%{http_code}", PAGE_URL], {
    maxBuffer: 20 * 1024 * 1024,
  });
  const cut = stdout.lastIndexOf("\n");
  const status = stdout.slice(cut + 1).trim();
  if (status !== "200") throw new Error(`Token page returned HTTP ${status} (Cloudflare may be blocking this client)`);
  const html = stdout.slice(0, cut);
  const json = html.match(/window\.initialData\s*=\s*(.+?);\s*$/m)?.[1];
  const token = json && JSON.parse(json)?.api?.authToken;
  if (!token) throw new Error("Could not find api.authToken in the ODEON page; the site layout may have changed");
  return token;
}

// The guest token is a JWT that lasts about 12 hours; reuse it until it nearly expires.
const tokenExpiry = (token) => {
  try {
    return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).exp * 1000;
  } catch {
    return 0;
  }
};
const TOKEN_MARGIN_MS = 10 * 60_000;
// Each refresh scrapes odeon.co.uk from the home IP, so they are rationed: never two at
// once, at most one a minute, and backing off from 30 seconds to 15 minutes after failures.
const REFRESH_MIN_MS = 60_000;
const BACKOFF_MS = 30_000;
const BACKOFF_MAX_MS = 15 * 60_000;

export class Odeon {
  /**
   * @param {string|null} [token]  a guest token, or null to fetch one on the first request
   * @param {object} [o]
   * @param {typeof fetch} [o.fetch]
   * @param {() => Promise<string>} [o.scrape]  fetches a fresh guest token
   * @param {() => number} [o.now]
   */
  constructor(token = null, { fetch: fetchImpl, scrape = guestToken, now = () => Date.now() } = {}) {
    this.fetch = fetchImpl ?? ((url, init) => fetch(url, init));
    this.scrape = scrape;
    this.now = now;
    this.refreshing = null; // the one refresh in flight, shared by every caller
    this.refreshAfter = 0; // no new refresh starts before this
    this.failures = 0;
    this.lastError = null;
    this.token = null;
    this.expiresAt = 0;
    if (token) this.setToken(token);
  }

  setToken(token) {
    this.token = token;
    this.expiresAt = tokenExpiry(token) || this.now() + 60 * 60_000;
  }

  /** A client that fetches its guest token on the first request. */
  static async connect(options) {
    return new Odeon(null, options);
  }

  /** Fetches a new guest token, sharing one scrape between concurrent callers. */
  refresh() {
    if (this.refreshing) return this.refreshing;
    const now = this.now();
    if (now < this.refreshAfter) {
      const wait = Math.ceil((this.refreshAfter - now) / 1000);
      return Promise.reject(new Error(`ODEON token refresh paused for ${wait}s${this.lastError ? ` after: ${this.lastError.message}` : ""}`));
    }
    this.refreshing = (async () => {
      try {
        this.setToken(await this.scrape());
        this.failures = 0;
        this.lastError = null;
        this.refreshAfter = this.now() + REFRESH_MIN_MS;
        return this.token;
      } catch (err) {
        this.failures++;
        this.lastError = err;
        this.refreshAfter = this.now() + Math.min(BACKOFF_MAX_MS, BACKOFF_MS * 2 ** (this.failures - 1));
        throw err;
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  async validToken() {
    if (this.refreshing) return this.refreshing;
    if (this.token && this.now() <= this.expiresAt - TOKEN_MARGIN_MS) return this.token;
    try {
      return await this.refresh();
    } catch (err) {
      // Renewing early failed; the old token still works until it actually expires.
      if (this.token && this.now() < this.expiresAt) return this.token;
      throw err;
    }
  }

  /** @returns {Promise<any>} the JSON response */
  async get(path, query = {}) {
    const url = new URL(path, API);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const request = (token) => this.fetch(url, {
      headers: { Authorization: `Bearer ${token}`, "User-Agent": UA },
      signal: AbortSignal.timeout(30_000),
    });
    const token = await this.validToken();
    let res = await request(token);
    if (res.status === 401) {
      // Revoked early. Every request refused with this token shares one refresh, and a
      // request that started with an older token just retries with the current one.
      await res.body?.cancel();
      res = await request(this.token === token ? await this.refresh() : await this.validToken());
    }
    if (!res.ok) throw Object.assign(new Error(`GET ${url.pathname} -> HTTP ${res.status}`), { status: res.status });
    return res.json();
  }

  /** All ODEON sites (UK and Ireland). */
  async sites() {
    return (await this.get("sites")).sites;
  }

  /** Every showtime on one business date at the given sites, with attributes and screens. */
  async showtimes(date, siteIds) {
    return this.get(`showtimes/by-business-date/${date}`, { siteIds: siteIds.join(",") });
  }

  /** Status of every seat for one showtime: Available, Sold, Broken, ... */
  async seatAvailability(showtimeId) {
    return this.get(`showtimes/${encodeURIComponent(showtimeId)}/seat-availability`);
  }

  /** Map of filmId -> sorted list of business dates with screenings at the site. */
  async screeningDates(siteId) {
    const { filmScreeningDates } = await this.get("film-screening-dates", { siteIds: siteId });
    const byFilm = new Map();
    for (const { businessDate, filmScreenings } of filmScreeningDates) {
      for (const { filmId } of filmScreenings) {
        if (!byFilm.has(filmId)) byFilm.set(filmId, []);
        byFilm.get(filmId).push(businessDate);
      }
    }
    for (const dates of byFilm.values()) dates.sort();
    return byFilm;
  }
}

export const slugify = (s) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

export const filmUrl = (film) => `https://www.odeon.co.uk/films/${slugify(film.title.text)}/${film.id}/`;
export const posterUrl = (film, width = 300) =>
  `https://vwc.odeon.co.uk/CDN/media/entity/get/FilmPosterGraphic/${film.id}?width=${width}`;
// ODEON's copy of the official BBFC symbol for a censor rating.
export const ratingIconUrl = (ratingId, width = 64) =>
  `https://vwc.odeon.co.uk/CDN/media/entity/get/RatingIconGraphic/${ratingId}?width=${width}`;
