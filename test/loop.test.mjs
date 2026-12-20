import assert from "node:assert/strict";
import test from "node:test";
import { failureWarnings } from "../src/loop.mjs";
import { parseWindow } from "../src/releases.mjs";
import { harness } from "./support/harness.mjs";

const MIN = 60_000;
const window = parseWindow("Tue,Wed 15:00-20:00");
const MONDAY_NOON = Date.parse("2027-03-01T12:00:00Z");
const TUESDAY_4PM = Date.parse("2027-03-02T16:00:00Z"); // London is on GMT in early March

function clock(start) {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms) };
}

async function failFor(warnings, c, minutes, every = 5) {
  for (let m = 0; m < minutes; m += every) {
    await warnings.failed(new Error("ODEON timed out"));
    c.advance(every * MIN);
  }
}

test("outside the release window, failures warn after three hours, once, then report recovery", async () => {
  const c = clock(MONDAY_NOON);
  const sent = [];
  const warnings = failureWarnings({ send: async (text) => sent.push(text), fastWindow: window, now: c.now });
  await failFor(warnings, c, 180);
  assert.deepEqual(sent, []);
  await failFor(warnings, c, 60);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /⚠️ Showtime has failed 37 checks in a row.*ODEON timed out/);
  await warnings.succeeded();
  assert.match(sent[1], /working again/);
  await warnings.succeeded();
  assert.equal(sent.length, 2);
});

test("inside the release window, failures warn after twenty minutes", async () => {
  const c = clock(TUESDAY_4PM);
  const sent = [];
  const warnings = failureWarnings({ send: async (text) => sent.push(text), fastWindow: window, now: c.now });
  await failFor(warnings, c, 20, 1);
  assert.deepEqual(sent, []);
  await warnings.failed(new Error("ODEON timed out"));
  assert.equal(sent.length, 1);
});

test("a failure count, when set, takes precedence, and a failing send is ignored", async () => {
  const c = clock(MONDAY_NOON);
  let calls = 0;
  const warnings = failureWarnings({ send: async () => { calls++; throw new Error("webhook down"); }, alertAfter: 2, now: c.now });
  assert.equal(await warnings.failed(new Error("x")), 1);
  assert.equal(await warnings.failed(new Error("x")), 2);
  assert.equal(calls, 1);
});

test("a check that lists no films feeds the failure warning", async (t) => {
  const c = clock(TUESDAY_4PM);
  const sent = [];
  const warnings = failureWarnings({ send: async (text) => sent.push(text), fastWindow: window, now: c.now });
  const h = await harness(t, { films: [{ id: "1", title: "Alpha" }], screenings: new Map([["1", ["2099-03-01"]]]) });
  await h.run();
  h.screenings = new Map();
  for (let i = 0; i <= 20; i++) {
    await h.run().then(() => warnings.succeeded(), (err) => warnings.failed(err));
    c.advance(MIN);
  }
  assert.equal(sent.length, 1);
  assert.match(sent[0], /listed no films/);
});
