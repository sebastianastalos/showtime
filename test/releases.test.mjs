import assert from "node:assert/strict";
import test from "node:test";
import { inWindow, nextDelay, parseWindow } from "../src/releases.mjs";

const MIN = 60_000;
const at = (iso) => Date.parse(iso);

test("release windows parse days, times and the off switch", () => {
  const cases = [
    ["Tue,Wed 15:00-20:00", { days: [2, 3], from: 900, to: 1200 }],
    ["tue, wed 15-20", { days: [2, 3], from: 900, to: 1200 }],
    ["Tuesday 9:30-10", { days: [2], from: 570, to: 600 }],
    ["Sun 0:00-24:00", { days: [0], from: 0, to: 1440 }],
    ["mon tue wed thu fri sat sun 00:00-00:01", { days: [1, 2, 3, 4, 5, 6, 0], from: 0, to: 1 }],
  ];
  for (const [spec, want] of cases) {
    const got = parseWindow(spec);
    assert.deepEqual({ days: [...got.days], from: got.from, to: got.to }, want, spec);
  }
  for (const off of ["", "  ", "off", "OFF", undefined, null]) assert.equal(parseWindow(off), null, String(off));
  for (const bad of ["Tue", "Tue 15:00", "Tue 20:00-15:00", "Tue 15:00-15:00", "Tue 15:00-25:00", "Xyz 15:00-20:00", "Tue 15:00-20:00 London", "15:00-20:00"]) {
    assert.throws(() => parseWindow(bad), /FAST_CHECK_WINDOW/, bad);
  }
});

test("the window is read in London time, across the BST and GMT changes", () => {
  const w = parseWindow("Tue,Wed 15:00-20:00");
  const cases = [
    // GMT (winter): London = UTC.
    ["2026-01-13T14:59:59Z", false],
    ["2026-01-13T15:00:00Z", true],
    ["2026-01-13T19:59:59Z", true],
    ["2026-01-13T20:00:00Z", false],
    ["2026-01-14T15:30:00Z", true], // Wednesday
    ["2026-01-15T15:30:00Z", false], // Thursday
    // BST (summer): London = UTC+1.
    ["2026-07-14T13:59:00Z", false],
    ["2026-07-14T14:00:00Z", true],
    ["2026-07-14T18:59:00Z", true],
    ["2026-07-14T19:00:00Z", false],
    // The Tuesday after the clocks go forward (29 March 2026) and back (25 October 2026).
    ["2026-03-31T14:00:00Z", true],
    ["2026-03-31T19:00:00Z", false],
    ["2026-10-27T14:00:00Z", false],
    ["2026-10-27T15:00:00Z", true],
    ["2026-10-27T19:30:00Z", true],
  ];
  for (const [iso, want] of cases) assert.equal(inWindow(w, at(iso)), want, iso);
  assert.equal(inWindow(null, at("2026-01-13T15:00:00Z")), false);

  // A window spanning the 01:00-02:00 hour that is skipped in spring and repeated in autumn.
  const night = parseWindow("Sun 01:00-02:00");
  assert.equal(inWindow(night, at("2026-03-29T00:59:00Z")), false); // 00:59 GMT
  assert.equal(inWindow(night, at("2026-03-29T01:00:00Z")), false); // 02:00 BST: the hour never happened
  assert.equal(inWindow(night, at("2026-10-25T00:30:00Z")), true); // 01:30 BST
  assert.equal(inWindow(night, at("2026-10-25T01:30:00Z")), true); // 01:30 GMT, the repeat
  assert.equal(inWindow(night, at("2026-10-25T02:00:00Z")), false);
});

test("the next delay is fast inside the window and wakes at its start, never late", () => {
  const w = parseWindow("Tue,Wed 15:00-20:00");
  const every = 5 * MIN;
  const fast = 1 * MIN;
  const cases = [
    ["outside, far from the window", "2026-01-12T10:00:00Z", every],
    ["inside", "2026-01-13T16:00:00Z", fast],
    ["last minute inside", "2026-01-13T19:59:00Z", fast],
    ["just after the end", "2026-01-13T20:00:00Z", every],
    ["3 minutes before the start", "2026-01-13T14:57:00Z", 3 * MIN],
    ["30 seconds before: the first fast step lands inside", "2026-01-13T14:59:30Z", fast],
    ["exactly one interval before", "2026-01-13T14:55:00Z", every],
    ["3 minutes before the start in BST", "2026-07-14T13:57:00Z", 3 * MIN],
    ["3 minutes before a GMT start, the first Tuesday after the change", "2026-10-27T14:57:00Z", 3 * MIN],
  ];
  for (const [name, iso, want] of cases) assert.equal(nextDelay(at(iso), every, fast, w), want, name);
  assert.equal(nextDelay(at("2026-01-13T16:00:00Z"), every, fast, null), every, "no window");
  assert.equal(nextDelay(at("2026-01-13T16:00:00Z"), every, every, w), every, "fast no quicker than every");
  assert.equal(nextDelay(at("2026-01-13T16:00:00Z"), every, 10 * MIN, w), every, "fast slower than every");
});
