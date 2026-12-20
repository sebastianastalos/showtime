// A fake ODEON client and webhook around the real check(), for detection tests.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, readJson, writeJson } from "../../src/check.mjs";

export const DAY = 864e5;
export const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * @param {import("node:test").TestContext} t
 * @param {object} o
 * @param {{id:string,title:string,releaseDate?:string}[]} o.films  the catalogue; edit freely between runs
 * @param {Map<string,string[]>} [o.screenings]  film id -> business dates; edit freely between runs
 * @param {object|null} [o.settings]  saved settings.json; most detection tests want every new film
 *   announced, so the default turns alertAll on. null leaves no settings file at all.
 * @param {boolean} [o.firstRun]  false: start as an established cinema with nothing seen yet
 * @param {(body:object) => number} [o.webhookStatus]  HTTP status for each webhook post
 * @param {number} [o.now]  start the clock here (Date only); advance with h.advance()
 * @param {boolean} [o.posters]  serve a poster image, so Discord alerts carry attachments
 */
export async function harness(t, { films, screenings = new Map(), settings = { alertAll: true }, firstRun = true, webhookStatus, now, posters = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "showtime-harness-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stateFile = join(dir, "state.json");
  const settingsFile = join(dir, "settings.json");
  const releaseLog = join(dir, "releases.jsonl");
  if (settings) await writeJson(settingsFile, settings);
  if (!firstRun) await writeJson(stateFile, { cinemas: { 1: { films: {}, datesTracked: true } } });
  if (now != null) t.mock.timers.enable({ apis: ["Date"], now });
  const h = { films, screenings, posts: [], requests: [], dir, stateFile, settingsFile, releaseLog, now: now ?? null };
  const odeon = {
    sites: async () => [{ id: "1", name: { text: "Example" } }],
    get: async (path) => {
      h.requests.push(path);
      return { films: h.films.map((f) => ({ id: f.id, title: { text: f.title }, releaseDate: f.releaseDate ?? "2099-01-01" })) };
    },
    screeningDates: async () => {
      h.requests.push("film-screening-dates");
      return new Map([...h.screenings].map(([k, v]) => [k, [...v]]));
    },
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options?.method !== "POST") {
      if (posters) return new Response(new Uint8Array(2000), { headers: { "content-type": "image/jpeg" } });
      return new Response(null, { status: 404 });
    }
    const form = options.body instanceof FormData;
    const body = form ? JSON.parse(options.body.get("payload_json")) : JSON.parse(options.body);
    h.posts.push({ ...body, form });
    const status = webhookStatus ? webhookStatus(body, h.posts.length) : 200;
    return new Response(status < 300 ? null : "rejected", { status });
  });
  h.cache = { odeon };
  h.run = (options = {}) =>
    check({
      cinemas: ["1"], stateFile, settingsFile, releaseLog, log: () => {}, cache: h.cache,
      webhook: "https://discord.invalid/api/webhooks/test", showtimes: async () => ({ days: [] }), catalogueEveryMs: -1, // a fresh catalogue every run, even on a frozen clock
      ...options,
    });
  h.advance = (ms) => {
    h.now += ms;
    t.mock.timers.setTime(h.now);
  };
  h.state = () => readJson(stateFile);
  h.settings = (value) => writeJson(settingsFile, value);
  /** What each post announced: embed titles, else the message text. */
  h.titles = () => h.posts.map((p) => (p.embeds?.length ? p.embeds.map((e) => e.title).join("|") : p.content ?? p.text));
  h.clear = () => h.posts.splice(0);
  return h;
}
