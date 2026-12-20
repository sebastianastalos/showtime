// Posts alerts to a Discord or Slack incoming webhook (detected from the URL).
// With no webhook configured, alerts are printed to the console.
//
// An alert may carry `posters` (image URLs, best first) and `days` (showtimes for the
// first few screening dates, from showtimes.mjs). Discord gets the poster as an
// attachment rather than a link: Showtime fetches it from home, which ODEON's CDN
// allows, so Discord never has to reach ODEON itself.

const fmtDate = (iso) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const fmtTime = (iso) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
const fmtRuntime = (min) => (min >= 60 ? `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ""}` : `${min}m`);

// Same order as the page: premium formats first.
const FORMAT_ORDER = ["Dolby Cinema", "IMAX", "iSense", "Infinity Vision", "Laser", "Standard"];
const FIELD_MAX = 1024; // Discord's limit for one field value
const MESSAGE_MAX = 5800; // Discord allows 6000 characters across a message's embeds
const POSTER_MAX_BYTES = 2_000_000;

function describe(a) {
  const span = a.dates.length > 1 ? `${fmtDate(a.dates[0])} – ${fmtDate(a.dates.at(-1))}` : fmtDate(a.dates[0]);
  const lines = [`**${a.cinema}** · ${a.dates.length} day${a.dates.length === 1 ? "" : "s"} listed (${span})`];
  const facts = [a.certificate, a.runtime ? fmtRuntime(a.runtime) : null, a.releaseDate ? `Released ${fmtDate(a.releaseDate)}` : null].filter(Boolean);
  if (facts.length) lines.push(facts.join(" · "));
  return lines.join("\n");
}

// One day's showtimes, grouped by format: "Dolby Cinema · 3D  [14:30](…) · [19:45](…)".
// Times link to ODEON's seat picker; if the links don't fit, plain times do.
function groups(showtimes) {
  const byLabel = new Map();
  for (const s of showtimes) {
    const label = [s.format, ...s.kinds].join(" · ");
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
    .map(([label, { list }]) => (md ? `**${label}**  ` : `${label}: `) + list.map(time).join(" · "))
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
  const more = a.dates.length - shown;
  if (!shown || more <= 0) return "";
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
      const payload = {
        username: "Showtime",
        content: batch.length > 1 ? many(batch.length) : batch[0].alert.test ? `🔔 Test from Showtime: this is how an alert for **${batch[0].alert.title}** looks` : one(batch[0].alert),
        embeds,
        attachments,
        allowed_mentions: { parse: [] },
      };
      if (attachments.length) form.append("payload_json", JSON.stringify(payload));
      // Packing can reorder films (starred first) and split on embed size.
      return { batch: batch.map((item) => item.alert), body: attachments.length ? form : payload };
    });
  return [
    ...build(items.filter((i) => i.alert.watched), (a) => `⭐ **${a.title}** is now bookable`, (n) => `⭐ ${n} watchlist films are now bookable`),
    ...build(items.filter((i) => !i.alert.watched), (a) => `🎟️ **${a.title}** is now bookable`, (n) => `🎟️ ${n} new films bookable`),
  ];
}

const slack = (batch) => ({
  text: batch.map((a) => `${a.watched ? "⭐" : "🎟️"} ${a.title} is bookable at ${a.cinema}`).join("\n"),
  blocks: batch.map((a) => {
    const days = (a.days ?? []).map((d) => `*${fmtDate(d.date)}*\n${dayText(d.showtimes, { md: false })}`).join("\n");
    return {
      type: "section",
      text: { type: "mrkdwn", text: `${a.watched ? "⭐" : "🎟️"} *<${a.url}|${a.title}>*\n${describe(a).replace(/\*\*/g, "*")}${days ? `\n${days}` : ""}`.slice(0, 3000) },
    };
  }),
});

function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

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
  if (!res.ok) throw new Error(`Webhook returned HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

/** Plain text message (used for the first-run "now tracking" confirmation). */
export async function sendText(webhook, text) {
  if (!webhook) return console.log(`[notify] ${text}`);
  const body = /hooks\.slack\.com/.test(webhook) ? { text } : { username: "Showtime", content: text, allowed_mentions: { parse: [] } };
  await post(webhook, body);
}

export async function sendAlerts(webhook, alerts, onDelivered = async () => {}) {
  if (!alerts.length) return;
  if (!webhook) {
    for (const a of alerts) {
      const days = (a.days ?? []).map((d) => `${fmtDate(d.date)}\n    ${dayText(d.showtimes, { md: false }).replace(/\n/g, "\n    ")}`).join("\n  ");
      console.log(`[notify] ${a.watched ? "⭐ " : ""}${a.title} @ ${a.cinema}\n  ${describe(a).replace(/\*\*/g, "").replace(/\n/g, "\n  ")}${days ? `\n  ${days}` : ""}\n  ${a.url}`);
    }
    return onDelivered(alerts);
  }
  const payloads = /hooks\.slack\.com/.test(webhook)
    ? chunk(alerts, 20).map((batch) => ({ batch, body: slack(batch) }))
    : await discord(alerts);
  for (const { batch, body } of payloads) {
    await post(webhook, body);
    await onDelivered(batch);
  }
}

/**
 * "Next week's times are out": one message when a film week's programme is released,
 * naming the starred films that have times that week.
 * @param {{cinema:string,start:string,end:string,total:number,starred:{title:string,url:string,days:number}[]}} w
 */
export async function sendWeek(webhook, w) {
  const sameMonth = w.start.slice(0, 7) === w.end.slice(0, 7);
  const range = `${sameMonth ? fmtDate(w.start).replace(/ \S+$/, "") : fmtDate(w.start)} – ${fmtDate(w.end)}`;
  const headline = `🗓️ Times for **${range}** are out at ${w.cinema}`;
  const list = (link) =>
    w.starred.length
      ? w.starred.map((f) => `⭐ ${link(f)} · ${f.days} day${f.days === 1 ? "" : "s"}`).join("\n")
      : "None of your starred films have times that week.";
  const films = `${w.total} film${w.total === 1 ? "" : "s"} showing.`;
  if (!webhook) return console.log(`[notify] ${headline.replace(/\*\*/g, "")}\n  ${films}\n  ${list((f) => f.title).replace(/\n/g, "\n  ")}`);
  if (/hooks\.slack\.com/.test(webhook)) {
    return post(webhook, { text: `${headline.replace(/\*\*/g, "*")}\n${films}\n${list((f) => `<${f.url}|${f.title}>`)}` });
  }
  await post(webhook, {
    username: "Showtime",
    content: headline,
    embeds: [{ title: range, description: `${films}\n\n${list((f) => `[${f.title}](${f.url})`)}`.slice(0, 4096), color: 0xf5b301 }],
    allowed_mentions: { parse: [] },
  });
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
