import assert from "node:assert/strict";
import test from "node:test";
import { sendAlerts, webhookProblem } from "../src/notify.mjs";

async function send(t, alert) {
  const posts = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options?.method !== "POST") return new Response(null, { status: 404 });
    posts.push(JSON.parse(options.body));
    return new Response(null, { status: 204 });
  });
  await sendAlerts("https://discord.invalid/api/webhooks/test", [{ siteIds: ["1"], cinema: "ODEON Example", url: "https://example.invalid/film", ...alert }]);
  return posts[0];
}

const showing = (date) => ({ date, showtimes: [{ id: date, startsAt: `${date}T19:00:00Z`, format: "Standard", kinds: [], soldOut: false, bookUrl: "https://example.invalid/book" }] });

test("only Discord webhooks are accepted; a Slack one is refused with a reason", () => {
  assert.equal(webhookProblem(""), null);
  assert.equal(webhookProblem("https://discord.com/api/webhooks/1/abc"), null);
  assert.equal(webhookProblem("http://localhost:8097/api/webhooks/test"), null);
  assert.match(webhookProblem("https://hooks.slack.com/services/T0/B0/x"), /Slack webhook, and Showtime only posts to Discord/);
  assert.match(webhookProblem("not a url"), /isn't a valid URL/);
});

test("a future release date reads 'Releases', a past one 'Released'", async (t) => {
  const future = await send(t, { title: "Soon", dates: ["2099-03-01"], releaseDate: "2099-03-06" });
  assert.match(future.embeds[0].description, /Releases Fri 6 Mar/);
  const past = await send(t, { title: "Out", dates: ["2099-03-01"], releaseDate: "2001-03-02" });
  assert.match(past.embeds[0].description, /Released Fri 2 Mar/);
});

test("the more-days link counts only dates after those shown", async (t) => {
  // Today has no showings left, so the first three days shown are the next three dates.
  const dates = ["2099-03-01", "2099-03-02", "2099-03-03", "2099-03-04", "2099-03-05"];
  const post = await send(t, { title: "Film", dates, days: [showing("2099-03-02"), showing("2099-03-03"), showing("2099-03-04")] });
  assert.match(post.embeds[0].description, /\[1 more day on ODEON\]/);
  const none = await send(t, { title: "Film", dates: dates.slice(0, 4), days: [showing("2099-03-02"), showing("2099-03-03"), showing("2099-03-04")] });
  assert.doesNotMatch(none.embeds[0].description, /more day/);
});
