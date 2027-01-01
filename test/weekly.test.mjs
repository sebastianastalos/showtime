import assert from "node:assert/strict";
import test from "node:test";
import { releasedWeeks } from "../src/releases.mjs";
import { harness } from "./support/harness.mjs";

// Tuesday 2 March 2027, 17:00 in London: the usual weekly release.
const TUESDAY = Date.parse("2027-03-02T17:00:00Z");
const HOUR = 3600_000;
const NEXT_WEEK = "2027-03-05"; // Friday
const films = (keys, dates) => new Map(keys.map((k) => [k, dates]));

test("an early batch for a far-off week neither counts nor hides that week's real release", () => {
  const record = {};
  // Monday 1 March: four family films go on sale for the week of 19 March.
  const early = films(["a", "b", "c", "d"], ["2027-03-20", "2027-03-21"]);
  assert.deepEqual(releasedWeeks(record, early, TUESDAY - 31 * HOUR, { showing: new Set() }), []);
  assert.deepEqual(record.weeks.pending, {});
  // Tuesday 16 March: the real release for that week.
  const keys = Array.from({ length: 12 }, (_, i) => `f${i}`);
  const release = films(keys, ["2027-03-19", "2027-03-20"]);
  assert.deepEqual(releasedWeeks(record, release, TUESDAY + 14 * 24 * HOUR, { showing: new Set(keys) }), ["2027-03-19"]);
});

test("new films going on sale early for next week aren't its release", () => {
  const record = {};
  const early = films(["n1", "n2", "n3", "n4"], [NEXT_WEEK]);
  assert.deepEqual(releasedWeeks(record, early, TUESDAY - 7 * HOUR, { showing: new Set() }), []);
  // The weekly release: films already showing get next week's dates.
  const showing = new Set(["s1", "s2", "s3", "s4", "s5"]);
  assert.deepEqual(releasedWeeks(record, films([...showing], [NEXT_WEEK]), TUESDAY, { showing }), [NEXT_WEEK]);
});

test("extra shows added to the current week aren't a release", () => {
  const record = {};
  const showing = new Set(["a", "b", "c", "d", "e"]);
  // Wednesday 3 March: extra Thursday shows for films already on.
  assert.deepEqual(releasedWeeks(record, films([...showing], ["2027-03-04"]), TUESDAY + 18 * HOUR, { showing }), []);
  assert.deepEqual(record.weeks.pending, {});
});

test("films pending from older state count as already showing", () => {
  const record = { weeks: { announced: [], ready: [], pending: { [NEXT_WEEK]: { a: TUESDAY - HOUR, b: TUESDAY - HOUR, c: TUESDAY - HOUR } } } };
  assert.deepEqual(releasedWeeks(record, films(["new"], [NEXT_WEEK]), TUESDAY, { showing: new Set() }), [NEXT_WEEK]);
});

// Four films on this week, then all of them get next week's times.
async function weeklyRelease(t, options) {
  const h = await harness(t, {
    now: TUESDAY - 2 * HOUR,
    films: ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"].map((title, i) => ({ id: String(i), title })),
    screenings: films(["0", "1", "2", "3"], ["2027-03-02", "2027-03-03"]),
    ...options,
  });
  await h.run();
  h.clear();
  h.advance(2 * HOUR);
  for (const id of ["0", "1", "2", "3"]) h.screenings.set(id, ["2027-03-02", "2027-03-03", NEXT_WEEK, "2027-03-06"]);
  return h;
}

test("a failed weekly announcement retries without any new dates, then stays sent", async (t) => {
  let failed = 0;
  const h = await weeklyRelease(t, {
    settings: { alertAll: false, watch: ["beta"] },
    webhookStatus: (body) => (/Times for/.test(body.content) && failed++ === 0 ? 503 : 200),
  });
  await h.run();
  assert.deepEqual((await h.state()).cinemas[1].weeks.ready, [NEXT_WEEK]);
  await h.run();
  await h.run();
  assert.equal(h.posts.length, 2);
  assert.match(h.posts[0].content, /Times for/);
  assert.match(h.posts[0].embeds[0].description, /4 films showing[\s\S]*\[Beta\]\(.*\) \(2 days\)/);
  assert.equal(h.posts[0].embeds[0].footer.text, "Only starred films get their own alerts.");
  assert.deepEqual((await h.state()).cinemas[1].weeks.announced, [NEXT_WEEK]);
});

test("the weekly message goes out even when an alert can't be sent", async (t) => {
  const h = await weeklyRelease(t, { webhookStatus: (body) => (JSON.stringify(body).includes("Epsilon") ? 503 : 200) });
  h.screenings.set("4", [NEXT_WEEK]); // a new film in the same check
  const err = await h.run().then(() => null, (e) => e);
  assert.match(err?.message, /HTTP 503/);
  assert.deepEqual(h.titles(), ["Epsilon", "Fri 5 – Thu 11 Mar"]);
  assert.match(h.posts[1].content, /Times for/);
  assert.equal(h.posts[1].embeds[0].footer, undefined); // every new film alerts, so no footnote
  assert.deepEqual((await h.state()).cinemas[1].weeks.announced, [NEXT_WEEK]);
});

// Last chance: four regular films get next week's times; starred films that don't are in
// their final week.
const THIS_WEEK = ["2027-03-03", "2027-03-04"];
const MARKED_AT = "2027-03-01T00:00:00.000Z";
async function finalWeek(t, { settings = {}, ...options } = {}) {
  const titles = ["Alpha", "Beta", "Gamma", "Delta", "Ending", "Booked It", "Later", "Unstarred", "Opera Live"];
  const h = await harness(t, {
    now: TUESDAY - 2 * HOUR,
    films: titles.map((title, i) => ({ id: String(i), title })),
    screenings: new Map(titles.map((title, i) => [String(i), title === "Later" ? [...THIS_WEEK, "2027-03-13"] : THIS_WEEK])),
    settings: {
      alertAll: false,
      watch: ["alpha", "ending", "booked it", "later", "opera live"],
      marks: { "booked it": { state: "booked", at: MARKED_AT } },
      ...settings,
    },
    ...options,
  });
  const run = h.run;
  h.run = (o = {}) => run({ ignore: ["^Opera"], ...o }); // config.json's event patterns
  await h.run();
  h.clear();
  h.advance(2 * HOUR);
  return h;
}
const release = (h, ids = ["0", "1", "2", "3"]) => {
  for (const id of ids) h.screenings.set(id, [...THIS_WEEK, NEXT_WEEK, "2027-03-06"]);
};
const finalPosts = (h) => h.posts.filter((p) => /Final week/.test(p.content));

test("a weekly release announces the final week of starred films it leaves out, once", async (t) => {
  const h = await finalWeek(t);
  release(h);
  await h.run();
  // Not Booked It (marked), Later (dates after next week), Opera Live (an event)
  // or the films with next week's times.
  assert.match(h.posts[0].content, /Times for/);
  const [last] = finalPosts(h);
  assert.equal(last.content, "⏳ Final week for **Ending** at ODEON Example");
  assert.deepEqual(last.embeds.map((e) => e.title), ["Ending"]);
  assert.match(last.embeds[0].description, /^Last showing Thu 4 Mar/);
  assert.match(last.embeds[0].url, /^https:/);
  // Later checks, and the next week's release, don't repeat it.
  await h.run();
  h.advance(7 * 24 * HOUR);
  for (const id of ["0", "1", "2", "3"]) h.screenings.set(id, [NEXT_WEEK, "2027-03-12"]);
  await h.run();
  assert.equal(h.posts.filter((p) => /Times for/.test(p.content)).length, 2);
  assert.equal(finalPosts(h).length, 1);
  assert.deepEqual((await h.state()).pendingLastChance, []);
});

test("several films in their final week share one message, with the last showing's time", async (t) => {
  const h = await finalWeek(t, { settings: { watch: ["ending", "unstarred"] } });
  release(h);
  const times = { "2027-03-04": [{ startsAt: "2027-03-04T18:00:00Z" }, { startsAt: "2027-03-04T20:15:00Z" }] };
  await h.run({ showtimes: async (ids, dates) => ({ days: dates.map((date) => ({ date, showtimes: times[date] ?? [] })) }) });
  const [last] = finalPosts(h);
  assert.equal(last.content, "⏳ Final week for 2 starred films at ODEON Example");
  assert.deepEqual(last.embeds.map((e) => e.title), ["Ending", "Unstarred"]);
  assert.match(last.embeds[0].description, /^Last showing Thu 4 Mar at 20:15\./);
});

test("the last showing is the latest one, not the last as text", async (t) => {
  const h = await finalWeek(t, { settings: { watch: ["ending"] } });
  release(h);
  // 21:00+01:00 is 20:00 in London that day, before 20:15+00:00.
  const showtimes = [{ startsAt: "2027-03-04T20:15:00+00:00" }, { startsAt: "2027-03-04T21:00:00+01:00" }];
  await h.run({ showtimes: async (ids, dates) => ({ days: dates.map((date) => ({ date, showtimes })) }) });
  assert.match(finalPosts(h)[0].embeds[0].description, /^Last showing Thu 4 Mar at 20:15\./);
});

test("no final week message without a real weekly release", async (t) => {
  const h = await finalWeek(t);
  release(h, ["0"]); // one film already showing with next week's times: not a release
  h.films.push({ id: "20", title: "New A" }, { id: "21", title: "New B" }, { id: "22", title: "New C" });
  for (const id of ["20", "21", "22"]) h.screenings.set(id, [NEXT_WEEK]); // new films on sale early
  await h.run();
  assert.deepEqual(finalPosts(h), []);
  assert.equal(h.posts.some((p) => /Times for/.test(p.content)), false);
});

test("a final week message that can't be sent now is retried, and the weekly one isn't held up", async (t) => {
  let failed = 0;
  const h = await finalWeek(t, { webhookStatus: (body) => (/Final week/.test(body.content) && failed++ === 0 ? 503 : 200) });
  release(h);
  const err = await h.run().then(() => null, (e) => e);
  assert.equal(err, null); // the check itself succeeded
  assert.equal(h.posts.filter((p) => /Times for/.test(p.content)).length, 1);
  assert.equal((await h.state()).pendingLastChance.length, 1);
  assert.equal((await h.state()).deliveryError.what, "last chance");
  await h.run();
  assert.equal(finalPosts(h).length, 2); // the failed attempt, then the retry
  assert.deepEqual((await h.state()).pendingLastChance, []);
  assert.ok((await h.state()).deliveryError.resolvedAt);
});
