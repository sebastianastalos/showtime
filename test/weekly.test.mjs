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
  assert.match(h.posts[0].embeds[0].description, /4 films showing[\s\S]*\[Beta\]\(.*\) · 2 days/);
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
