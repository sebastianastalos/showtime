// Posts alerts to a Discord or Slack incoming webhook (detected from the URL).
// With no webhook configured, alerts are printed to the console.

const fmtDate = (iso) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

function describe(a) {
  const span = a.dates.length > 1 ? `${fmtDate(a.dates[0])} – ${fmtDate(a.dates.at(-1))}` : fmtDate(a.dates[0]);
  const lines = [`**${a.cinema}** · ${a.dates.length} day${a.dates.length === 1 ? "" : "s"} listed (${span})`];
  if (a.releaseDate) lines.push(`Release: ${fmtDate(a.releaseDate)}${a.runtime ? ` · ${a.runtime} min` : ""}`);
  return lines.join("\n");
}

// Watchlist films go in their own message so the notification preview names them.
const discord = (alerts) => {
  const watched = alerts.filter((a) => a.watched);
  const other = alerts.filter((a) => !a.watched);
  const build = (list, one, many, color) =>
    chunk(list, 10).map((batch) => ({
      username: "Showtime",
      content: batch.length === 1 ? one(batch[0]) : many(batch.length),
      embeds: batch.map((a) => ({ title: a.title, url: a.url, description: describe(a), color })),
      allowed_mentions: { parse: [] },
    }));
  return [
    ...build(watched, (a) => `⭐ **${a.title}** is now bookable`, (n) => `⭐ ${n} watchlist films are now bookable`, 0xf5b301),
    ...build(other, () => "🎟️ New film bookable", (n) => `🎟️ ${n} new films bookable`, 0x1d3c8f),
  ];
};

const slack = (alerts) =>
  chunk(alerts, 20).map((batch) => ({
    text: batch.map((a) => `${a.watched ? "⭐" : "🎟️"} ${a.title} is bookable at ${a.cinema}`).join("\n"),
    blocks: batch.map((a) => ({
      type: "section",
      text: { type: "mrkdwn", text: `${a.watched ? "⭐" : "🎟️"} *<${a.url}|${a.title}>*\n${describe(a).replace(/\*\*/g, "*")}` },
    })),
  }));

function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

async function post(url, body) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Webhook returned HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

/** Plain text message (used for the first-run "now tracking" confirmation). */
export async function sendText(webhook, text) {
  if (!webhook) return console.log(`[notify] ${text}`);
  const body = /hooks\.slack\.com/.test(webhook) ? { text } : { username: "Showtime", content: text };
  await post(webhook, body);
}

export async function sendAlerts(webhook, alerts) {
  if (!alerts.length) return;
  if (!webhook) {
    for (const a of alerts) console.log(`[notify] ${a.watched ? "⭐ " : ""}${a.title} @ ${a.cinema}\n  ${describe(a).replace(/\*\*/g, "").replace(/\n/g, "\n  ")}\n  ${a.url}`);
    return;
  }
  const payloads = /hooks\.slack\.com/.test(webhook) ? slack(alerts) : discord(alerts);
  for (const p of payloads) await post(webhook, p);
}
