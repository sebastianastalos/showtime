import assert from "node:assert/strict";
import test from "node:test";
import { businessDate, londonDate } from "../src/dates.mjs";
import { releasedWeeks } from "../src/releases.mjs";
import { createShowtimes } from "../src/showtimes.mjs";

test("today is a London date, not a UTC one", () => {
  // 23:30 UTC in summer is already tomorrow in London.
  assert.equal(londonDate(Date.parse("2026-07-01T23:30:00Z")), "2026-07-02");
  assert.equal(londonDate(Date.parse("2026-12-20T23:30:00Z")), "2026-12-20");
});

test("the business date holds yesterday until early morning", () => {
  assert.equal(businessDate(Date.parse("2026-07-02T00:30:00Z")), "2026-07-01");
  assert.equal(businessDate(Date.parse("2026-07-02T06:00:00Z")), "2026-07-02");
});

test("an after-midnight launch showing stays in its alert", async (t) => {
  // 00:10 London time on Saturday: the 00:45 launch showing belongs to Friday's business date.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-07-03T23:10:00Z") });
  const requested = [];
  const showtimes = createShowtimes(() => ({
    showtimes: async (date) => {
      requested.push(date);
      return {
        showtimes: date === "2026-07-03"
          ? [{ id: "s1", filmId: "f", attributeIds: [], schedule: { startsAt: "2026-07-03T23:45:00Z" } }]
          : [],
      };
    },
  }));
  const { days } = await showtimes(["f"], ["2026-07-03", "2026-07-04"], ["1"]);
  assert.deepEqual(requested, ["2026-07-03", "2026-07-04"]);
  assert.deepEqual(days.map((d) => d.date), ["2026-07-03"]);
});

test("weekly release tracking keeps a week until its last London day is over", () => {
  // Thursday 23:30 UTC in summer is Friday in London, so the week ending Thursday has passed.
  const record = { weeks: { announced: ["2026-06-26"], pending: {}, ready: [] } };
  releasedWeeks(record, new Map(), Date.parse("2026-07-02T22:30:00Z"));
  assert.deepEqual(record.weeks.announced, ["2026-06-26"]);
  releasedWeeks(record, new Map(), Date.parse("2026-07-02T23:30:00Z"));
  assert.deepEqual(record.weeks.announced, []);
});

test("one date ODEON can't answer for doesn't lose the other dates' times", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-22T12:00:00Z") });
  let asked = 0;
  let broken = ["2026-12-26"];
  const showtimes = createShowtimes(() => ({
    showtimes: async (date) => {
      asked++;
      if (broken.includes(date)) throw Object.assign(new Error("HTTP 404"), { status: 404 });
      return { showtimes: [{ id: date, filmId: "f", attributeIds: [], schedule: { startsAt: `${date}T19:00:00Z` } }] };
    },
  }));
  const dates = ["2026-12-23", "2026-12-26", "2026-12-27"];
  const result = await showtimes(["f"], dates, ["1"]);
  assert.deepEqual(result.days.map((d) => d.date), ["2026-12-23", "2026-12-27"]);
  assert.deepEqual(result.failed, ["2026-12-26"]);
  await showtimes(["f"], dates, ["1"]);
  assert.equal(asked, 3, "a missing date isn't asked for again straight away");
  await assert.rejects(showtimes(["f"], ["2026-12-26"], ["1"]), /404/);
  broken = [];
  assert.equal("failed" in await showtimes(["f"], ["2026-12-23"], ["1"]), false);
});
