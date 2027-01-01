// Posts alerts to a Discord incoming webhook. With no webhook configured, alerts are
// printed to the console.
//
// An alert may carry `posters` (image URLs, best first) and `days` (showtimes for the
// first few screening dates, from showtimes.mjs). Discord gets the poster as an
// attachment rather than a link: Showtime fetches it from home, which ODEON's CDN
// allows, so Discord never has to reach ODEON itself.
//
// An alert's `kind` is "new" (the default), "back" (a new run after a break) or
// "general" (general booking opened after a starred film's preview).
//
// A message the webhook rejects outright (HTTP 4xx other than 429) is retried smaller:
// without posters, then as plain text, then one film per message. A film that still
// can't be sent is set aside rather than blocking every later alert.

import { londonDate } from "./dates.mjs";

const fmtDate = (iso) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const fmtTime = (iso) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
const fmtRuntime = (min) => (min >= 60 ? `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ""}` : `${min}m`);

// Same order as the page: premium formats first.
const FORMAT_ORDER = ["Dolby Cinema", "IMAX", "iSense", "Infinity Vision", "Laser", "Standard"];
const FIELD_MAX = 1024; // Discord's limit for one field value
const MESSAGE_MAX = 5800; // Discord allows 6000 characters across a message's embeds
const POSTER_MAX_BYTES = 2_000_000;

const released = (date) => `${date > londonDate() ? "Releases" : "Released"} ${fmtDate(date)}`;
const KIND_LINE = { back: "Back for a new run", general: "General booking is now open" };

function describe(a) {
  const span = a.dates.length > 1 ? `${fmtDate(a.dates[0])} – ${fmtDate(a.dates.at(-1))}` : fmtDate(a.dates[0]);
  const lines = [`**${a.cinema}**, ${a.dates.length} day${a.dates.length === 1 ? "" : "s"} listed (${span})`];
  const facts = [a.certificate, a.runtime ? fmtRuntime(a.runtime) : null, a.releaseDate ? released(a.releaseDate) : null].filter(Boolean);
  if (facts.length) lines.push(facts.join(", "));
  if (KIND_LINE[a.kind]) lines.unshift(KIND_LINE[a.kind]);
  return lines.join("\n");
}

const icon = (a) => (a.watched ? "⭐" : "🎟️");
// "is now bookable", "is back", "is open for general booking"
const VERB = { back: "is back", general: "is open for general booking" };
const verb = (a) => VERB[a.kind] ?? "is now bookable";

// One day's showtimes, grouped by format: "Dolby Cinema, 3D  [14:30](…), [19:45](…)".
// Times link to ODEON's seat picker; if the links don't fit, plain times do.
function groups(showtimes) {
  const byLabel = new Map();
  for (const s of showtimes) {
    const label = [s.format, ...s.kinds].join(", ");
    (byLabel.get(label) ?? byLabel.set(label, { format: s.format, list: [] }).get(label)).list.push(s);
  }
  return [...byLabel].sort(([, a], [, b]) => FORMAT_ORDER.indexOf(a.format) - FORMAT_ORDER.indexOf(b.format));
}

function dayText(showtimes, { links = true, md = true } = {}) {
  const time = (s) => {
    const t = fmtTime(s.startsAt);
    if (s.soldOut) return md ? `~~${t}~~` : `${t} (sold out)`;
    return links && md ? `[${t}](${s.bookUrl})` : t;
  };
  return groups(showtimes)
    .map(([label, { list }]) => (md ? `**${label}**  ` : `${label}: `) + list.map(time).join(", "))
    .join("\n");
}

// Linked times if every day fits, so one alert never mixes linked and plain days.
function dayFields(a) {
  const days = a.days ?? [];
  const links = days.every(({ showtimes }) => dayText(showtimes).length <= FIELD_MAX);
  return days.map(({ date, showtimes }) => {
    let value = dayText(showtimes, { links });
    if (value.length > FIELD_MAX) value = `${value.slice(0, FIELD_MAX - 1)}…`;
    return { name: fmtDate(date), value };
  });
}

function moreLine(a) {
  const shown = a.days?.length ?? 0;
  if (!shown) return "";
  // Only dates after the last one shown: a date with no showings left (later today, say)
  // was skipped, not left for ODEON.
  const last = a.days.at(-1).date;
  const more = a.dates.filter((d) => d > last).length;
  if (more <= 0) return "";
  return `\n[${more} more day${more === 1 ? "" : "s"} on ODEON](${a.url})`;
}

async function fetchPoster(urls = []) {
  for (const url of urls) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      const type = res.headers.get("content-type") ?? "";
      if (!res.ok || !type.startsWith("image/")) continue; // ODEON answers a missing poster with a 404 page
      const bytes = await res.arrayBuffer();
      if (bytes.byteLength < 1000 || bytes.byteLength > POSTER_MAX_BYTES) continue;
      return { blob: new Blob([bytes], { type }), ext: type.includes("png") ? "png" : type.includes("webp") ? "webp" : "jpg" };
    } catch {}
  }
  return null;
}

const embedSize = (e) =>
  (e.title?.length ?? 0) + (e.description?.length ?? 0) + (e.fields ?? []).reduce((n, f) => n + f.name.length + f.value.length, 0);

// Watchlist films go in their own message so the notification preview names them.
async function discord(alerts) {
  // A few at a time: a big batch of new films shouldn't hit ODEON's CDN all at once.
  const posters = [];
  for (let i = 0; i < alerts.length; i += 4) posters.push(...(await Promise.all(alerts.slice(i, i + 4).map((a) => fetchPoster(a.posters)))));
  const items = alerts.map((a, i) => {
    const embed = {
      title: a.title.slice(0, 256),
      url: a.url,
      description: describe(a) + moreLine(a),
      color: a.watched ? 0xf5b301 : 0x1d3c8f,
    };
    const fields = dayFields(a);
    if (fields.length) embed.fields = fields;
    return { alert: a, embed, poster: posters[i] };
  });

  // Pack embeds into messages: at most 10 each and within Discord's character limit.
  const pack = (list) => {
    const batches = [];
    let batch = [];
    let size = 0;
    for (const item of list) {
      const n = embedSize(item.embed);
      if (batch.length && (batch.length === 10 || size + n > MESSAGE_MAX)) {
        batches.push(batch);
        batch = [];
        size = 0;
      }
      batch.push(item);
      size += n;
    }
    if (batch.length) batches.push(batch);
    return batches;
  };
  const build = (list, one, many) =>
    pack(list).map((batch) => {
      const alerts = batch.map((item) => item.alert);
      const content = batch.length > 1 ? many(alerts) : alerts[0].test ? `🔔 Test from Showtime: this is how an alert for **${alerts[0].title}** looks` : one(alerts[0]);
      const form = new FormData();
      const attachments = [];
      const embeds = batch.map(({ embed, poster }) => {
        if (!poster) return embed;
        const id = attachments.length;
        const filename = `poster-${id}.${poster.ext}`;
        attachments.push({ id, filename });
        form.append(`files[${id}]`, poster.blob, filename);
        return { ...embed, thumbnail: { url: `attachment://${filename}` } };
      });
      const payload = { username: "Showtime", content, embeds, attachments, allowed_mentions: { parse: [] } };
      if (attachments.length) form.append("payload_json", JSON.stringify(payload));
      // Packing can reorder films (starred first) and split on embed size.
      // Without posters: the first fallback if Discord rejects the message.
      const plain = attachments.length ? { ...payload, embeds: batch.map(({ embed }) => embed), attachments: [] } : null;
      return { batch: alerts, body: attachments.length ? form : payload, plain };
    });
  const one = (a) => `${icon(a)} **${a.title}** ${verb(a)}`;
  const many = (watched) => (alerts) => {
    const kinds = new Set(alerts.map((a) => a.kind ?? "new"));
    const kind = kinds.size === 1 ? [...kinds][0] : "new";
    const n = alerts.length;
    if (kind === "back") return `${watched ? "⭐" : "🎟️"} ${n} ${watched ? "watchlist " : ""}films are back`;
    if (kind === "general") return `⭐ ${n} watchlist films are open for general booking`;
    return watched ? `⭐ ${n} watchlist films are now bookable` : `🎟️ ${n} new films bookable`;
  };
  return [
    ...build(items.filter((i) => i.alert.watched), one, many(true)),
    ...build(items.filter((i) => !i.alert.watched), one, many(false)),
  ];
}

// The plainest form of an alert, one line per film, for when a richer message is rejected.
const TEXT_MAX = 1900; // Discord allows 2000 characters of content
function textBody(batch) {
  const line = (a) => `${a.test ? "🔔 Test from Showtime: " : ""}${icon(a)} **${a.title}** ${verb(a)} at ${a.cinema}: <${a.url}>`;
  return textMessage(batch.map(line).join("\n"));
}
const textMessage = (text) => ({
  username: "Showtime", content: text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX - 1)}…` : text, allowed_mentions: { parse: [] },
});

/**
 * Why a webhook URL can't be used, or null. Only Discord webhooks are supported: a Slack
 * one would reject every message, so it is refused at startup instead.
 * @param {string} url
 */
export function webhookProblem(url) {
  if (!url) return null;
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "WEBHOOK_URL isn't a valid URL";
  }
  if (host === "hooks.slack.com" || host.endsWith(".slack.com")) {
    return "WEBHOOK_URL is a Slack webhook, and Showtime only posts to Discord. Use a Discord channel webhook (Server Settings → Integrations → Webhooks)";
  }
  return null;
}

/** An error for a webhook response; `status` is the HTTP status. */
export class WebhookError extends Error {
  constructor(status, detail) {
    super(`Webhook returned HTTP ${status}: ${detail}`);
    this.status = status;
  }
}

// The webhook itself is missing or refuses us: every message would fail alike, so
// nothing is set aside and the messages wait until the webhook is fixed.
const WEBHOOK_UNUSABLE = new Set([401, 403, 404]);

/** The webhook rejected this message for what it contains, so resending it unchanged won't help. */
export const isRejected = (err) => err instanceof WebhookError && err.status >= 400 && err.status < 500 && err.status !== 429 && !WEBHOOK_UNUSABLE.has(err.status);

async function post(url, body, retried = false) {
  const form = body instanceof FormData;
  const res = await fetch(url, {
    method: "POST",
    ...(form ? {} : { headers: { "Content-Type": "application/json" } }),
    body: form ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 429 && !retried) {
    // Discord rate limit: wait as long as it asks (capped), then try once more.
    const wait = Math.min(Number(res.headers.get("retry-after")) || 2, 30);
    await new Promise((r) => setTimeout(r, wait * 1000));
    return post(url, body, true);
  }
  if (!res.ok) throw new WebhookError(res.status, (await res.text()).slice(0, 200));
}

/** Plain text message (used for the first-run "now tracking" confirmation). */
export async function sendText(webhook, text) {
  if (!webhook) return console.log(`[notify] ${text}`);
  await post(webhook, { username: "Showtime", content: text, allowed_mentions: { parse: [] } });
}

// Posts the first body the webhook accepts. Throws at once on anything but a rejection
// (a network error, 429, 5xx, or an unusable webhook), else the last rejection.
async function postFirst(webhook, bodies) {
  let rejection;
  for (const body of bodies) {
    try {
      return await post(webhook, body);
    } catch (err) {
      if (!isRejected(err)) throw err;
      rejection = err;
    }
  }
  throw rejection;
}

/**
 * Sends alerts in as few messages as fit. `onSettled(batch)` runs once a batch needs no
 * further attempts: delivered, or set aside after `onRejected(alert, err)`.
 * Throws on a failure that a later retry might get past.
 *
 * @param {string} webhook
 * @param {any[]} alerts
 * @param {(batch: any[]) => void|Promise<void>} [onSettled]
 * @param {(alert: any, err: any) => void|Promise<void>} [onRejected]
 */
export async function sendAlerts(webhook, alerts, onSettled = async () => {}, onRejected = async () => {}) {
  if (!alerts.length) return;
  if (!webhook) {
    for (const a of alerts) {
      const days = (a.days ?? []).map((d) => `${fmtDate(d.date)}\n    ${dayText(d.showtimes, { md: false }).replace(/\n/g, "\n    ")}`).join("\n  ");
      console.log(`[notify] ${a.watched ? "⭐ " : ""}${a.title} @ ${a.cinema}\n  ${describe(a).replace(/\*\*/g, "").replace(/\n/g, "\n  ")}${days ? `\n  ${days}` : ""}\n  ${a.url}`);
    }
    return onSettled(alerts);
  }
  for (const { batch, body, plain } of await discord(alerts)) {
    try {
      await post(webhook, body);
      await onSettled(batch);
      continue;
    } catch (err) {
      if (!isRejected(err)) throw err;
    }
    // Rejected: try smaller, plainer messages before giving up on any film.
    try {
      await postFirst(webhook, [plain, textBody(batch)].filter(Boolean));
      await onSettled(batch);
      continue;
    } catch (err) {
      if (!isRejected(err)) throw err;
      if (batch.length === 1) {
        await onRejected(batch[0], err);
        await onSettled(batch);
        continue;
      }
    }
    for (const a of batch) {
      try {
        await post(webhook, textBody([a]));
      } catch (err) {
        if (!isRejected(err)) throw err;
        await onRejected(a, err);
      }
      await onSettled([a]);
    }
  }
}

/**
 * "Next week's times are out": one message when a film week's programme is released,
 * naming the starred films that have times that week.
 * @param {{cinema:string,start:string,end:string,total:number,alertAll?:boolean,starred:{title:string,url:string,days:number}[]}} w
 */
export async function sendWeek(webhook, w) {
  const sameMonth = w.start.slice(0, 7) === w.end.slice(0, 7);
  const range = `${sameMonth ? fmtDate(w.start).replace(/ \S+$/, "") : fmtDate(w.start)} – ${fmtDate(w.end)}`;
  const headline = `🗓️ Times for **${range}** are out at ${w.cinema}`;
  const list = (link) =>
    w.starred.length
      ? w.starred.map((f) => `⭐ ${link(f)} (${f.days} day${f.days === 1 ? "" : "s"})`).join("\n")
      : "None of your starred films have times that week.";
  const films = `${w.total} film${w.total === 1 ? "" : "s"} showing.`;
  if (!webhook) return console.log(`[notify] ${headline.replace(/\*\*/g, "")}\n  ${films}\n  ${list((f) => f.title).replace(/\n/g, "\n  ")}`);
  const text = `${headline}\n${films}\n${list((f) => f.title)}`;
  await postFirst(webhook, [
    {
      username: "Showtime",
      content: headline,
      embeds: [{
        title: range, description: `${films}\n\n${list((f) => `[${f.title}](${f.url})`)}`.slice(0, 4096), color: 0xf5b301,
        ...(w.alertAll ? {} : { footer: { text: "Only starred films get their own alerts." } }),
      }],
      allowed_mentions: { parse: [] },
    },
    textMessage(text),
  ]);
}

/**
 * "Final week for …": starred films that have dates now but none in the film week just
 * released, in one message per batch of ten. `lastAt` (the last showing's start) is
 * optional; without it the message gives the date alone.
 * @param {string} webhook
 * @param {{cinema:string, films:{title:string, url:string, last:string, lastAt?:string|null}[]}} o
 */
export async function sendLastChance(webhook, { cinema, films }) {
  const when = (f) => `Last showing ${fmtDate(f.last)}${f.lastAt ? ` at ${fmtTime(f.lastAt)}` : ""}`;
  const headline = (list) => (list.length === 1 ? `⏳ Final week for **${list[0].title}**` : `⏳ Final week for ${list.length} starred films`);
  if (!webhook) {
    return console.log(`[notify] ${headline(films).replace(/\*\*/g, "")} at ${cinema}\n${films.map((f) => `  ${f.title}: ${when(f)} ${f.url}`).join("\n")}`);
  }
  for (let i = 0; i < films.length; i += 10) {
    const list = films.slice(i, i + 10);
    const text = `${headline(list)} at ${cinema}\n${list.map((f) => `**${f.title}**, ${when(f).replace(/^L/, "l")}: <${f.url}>`).join("\n")}`;
    await postFirst(webhook, [
      {
        username: "Showtime",
        content: `${headline(list)} at ${cinema}`,
        embeds: list.map((f) => ({ title: f.title.slice(0, 256), url: f.url, description: `${when(f)}. Nothing listed for next week yet.`, color: 0xe3b25a })),
        allowed_mentions: { parse: [] },
      },
      textMessage(text),
    ]);
  }
}

// Showtimes for an alert's first few screening dates; an alert still goes out without them.
export const ALERT_DAYS = 3;
export async function addShowtimes(alerts, showtimes, log = console.log) {
  for (const a of alerts) {
    try {
      const { days } = await showtimes(a.filmIds, a.dates.slice(0, ALERT_DAYS + 1), a.siteIds);
      a.days = days.slice(0, ALERT_DAYS);
    } catch (err) {
      log(`showtimes for the ${a.title} alert failed: ${err.message}`);
    }
  }
}
