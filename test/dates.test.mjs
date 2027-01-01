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

test("the business date rolls over at 6am by London's clocks, whatever the season", () => {
  const cases = [
    // A winter day and a summer day.
    ["2026-01-15T00:00:00Z", "2026-01-14"], ["2026-01-15T05:59:59Z", "2026-01-14"], ["2026-01-15T06:00:00Z", "2026-01-15"], ["2026-01-15T23:59:59Z", "2026-01-15"],
    ["2026-07-14T23:00:00Z", "2026-07-14"], ["2026-07-15T04:59:59Z", "2026-07-14"], ["2026-07-15T05:00:00Z", "2026-07-15"], ["2026-07-15T22:59:59Z", "2026-07-15"],
    // The clocks go forward on 29 March 2026: 00:59:59 GMT is followed by 02:00 BST.
    ["2026-03-29T00:00:00Z", "2026-03-28"], ["2026-03-29T00:59:59Z", "2026-03-28"], ["2026-03-29T01:00:00Z", "2026-03-28"],
    ["2026-03-29T04:59:59Z", "2026-03-28"], ["2026-03-29T05:00:00Z", "2026-03-29"], ["2026-03-29T05:59:59Z", "2026-03-29"], ["2026-03-29T06:00:00Z", "2026-03-29"],
    ["2026-03-30T04:59:59Z", "2026-03-29"], ["2026-03-30T05:00:00Z", "2026-03-30"],
    // They go back on 25 October 2026: 01:00 to 01:59 happens twice, in BST and then GMT.
    ["2026-10-24T23:00:00Z", "2026-10-24"], ["2026-10-25T00:30:00Z", "2026-10-24"], ["2026-10-25T01:30:00Z", "2026-10-24"],
    ["2026-10-25T05:00:00Z", "2026-10-24"], ["2026-10-25T05:59:59Z", "2026-10-24"], ["2026-10-25T06:00:00Z", "2026-10-25"],
    ["2026-10-26T05:59:59Z", "2026-10-25"], ["2026-10-26T06:00:00Z", "2026-10-26"],
    // Yesterday can be in another month or year.
    ["2027-01-01T05:59:59Z", "2026-12-31"], ["2028-03-01T00:30:00Z", "2028-02-29"],
  ];
  for (const [at, date] of cases) assert.equal(businessDate(Date.parse(at)), date, at);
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

test("times either side of the autumn clock change are in the order they happen", async (t) => {
  // 25 October 2026: 01:30+01:00 is half an hour before 01:00+00:00, though it sorts after it as text.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-10-24T12:00:00Z") });
  const starts = ["2026-10-25T01:00:00+00:00", "2026-10-25T01:30:00+01:00", "2026-10-24T20:00:00+01:00"];
  const showtimes = createShowtimes(() => ({
    showtimes: async () => ({ showtimes: starts.map((startsAt) => ({ id: startsAt, filmId: "f", attributeIds: [], schedule: { startsAt } })) }),
  }));
  const { days } = await showtimes(["f"], ["2026-10-24"], ["1"]);
  assert.deepEqual(days[0].showtimes.map((s) => s.startsAt), [starts[2], starts[1], starts[0]]);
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
