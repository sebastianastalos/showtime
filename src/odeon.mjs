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

export class Odeon {
  constructor(token) {
    this.setToken(token);
  }

  setToken(token) {
    this.token = token;
    this.expiresAt = tokenExpiry(token) || Date.now() + 60 * 60_000;
  }

  static async connect() {
    return new Odeon(await guestToken());
  }

  async get(path, query = {}, retried = false) {
    if (Date.now() > this.expiresAt - TOKEN_MARGIN_MS) this.setToken(await guestToken());
    const url = new URL(path, API);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${this.token}`, "User-Agent": UA }, signal: AbortSignal.timeout(30_000) });
    if (res.status === 401 && !retried) {
      this.setToken(await guestToken()); // revoked early: fetch a fresh one once
      return this.get(path, query, true);
    }
    if (!res.ok) throw new Error(`GET ${url.pathname} -> HTTP ${res.status}`);
    return res.json();
  }

  /** All ODEON sites (UK and Ireland). */
  async sites() {
    return (await this.get("sites")).sites;
  }

  /** Every film in ODEON's catalogue, including ones not yet showing. */
  async films() {
    return (await this.get("films")).films;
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
export const cinemaUrl = (site) => `https://www.odeon.co.uk/cinemas/${slugify(site.name.text)}/`;
