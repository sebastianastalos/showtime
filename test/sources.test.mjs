import assert from "node:assert/strict";
import test from "node:test";
import { feed, parseSchedule, withSchedule, scheduleMatcher } from "../src/sources.mjs";

const date = '<div class="release-date-row"><p>Friday 5 February 2027</p></div>';

const row = (name, dist) => `<div class="film-summary-row"><h4 class="film-title">${name}</h4><div class="distributor">${dist}</div></div>`;

test("distributor schedule keeps dates, handles both types of credit and isolates unknown dates", () => {
  const rows = parseSchedule(date + row("One &amp; Only (30th Anniversary &#8211; 4K)", '<img alt="Example Logo">')
    + row("New film", "<div>Sample Films</div>") + '<div class="release-date-row"><p>TBC</p></div>' + row("No date", ""));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].title, "One & Only");
  assert.equal(rows[0].distributor, "Example");
  assert.equal(rows[1].distributor, "Sample Films");
  assert.equal(rows[0].date, "2027-02-05");
  assert.equal(rows[1].returning, false);
  assert.equal(rows[0].year, 1997);
});

test("schedule promotion requires corroboration and never becomes a local screening", () => {
  const rows = parseSchedule(date + row("One (30th Anniversary)", "") + row("Two (Restoration)", ""));
  const f = { title: "ONE", originalYear: 1997, anniversary: 30, status: "following" };
  const match = scheduleMatcher(rows);
  assert.equal(match({ ...f, originalYear: 2010 }), undefined);
  assert.equal(match({ title: "Two" }), undefined);
  assert.equal(match({ title: "Two", ukDate: "2027-02-05" }), rows[1]);
  const result = withSchedule({ films: [f] }, { rows }, "2027-01-01");
  assert.equal(result.films[0].distribution, rows[0]);
  assert.equal(result.films[0].status, "following");
  assert.deepEqual(result.returns, [rows[1]]);
  assert.equal(withSchedule({ films: [f] }, { rows }, "2027-02-06").films[0].distribution, undefined);
});

test("one feed request serves concurrent readers and cached reads survive a temporary outage", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  let count = 0;
  t.mock.method(globalThis, "fetch", async () => new Response(++count === 1 ? date + row("Film", "") : "changed layout"));
  const source = feed("https://example.invalid", parseSchedule, { log: () => {} });
  await Promise.all([source.read(), source.read()]);
  assert.equal((await source.read()).rows.length, 1);
  assert.equal(count, 1);
  now += 13 * 3600_000;
  assert.equal((await source.read()).stale, true);
  assert.equal(source.current.rows.length, 1);
  now += 12 * 3600_000;
  assert.equal((await source.read()).unavailable, true);
  assert.deepEqual(source.current.rows, []);
});

test("an anniversary scheduled across New Year is linked once with evidence of the milestone", () => {
  const rows = parseSchedule(date + row("Winter (30th Anniversary)", ""));
  const film = { title: "Winter", originalYear: 1996, originalDate: "1996-12-20" };
  const result = withSchedule({ films: [film] }, { rows }, "2026-12-01");
  assert.equal(result.films[0].distribution, rows[0]);
  assert.deepEqual(result.returns, []);
  const match = scheduleMatcher(rows);
  assert.equal(match({ ...film, originalYear: 1995 }), undefined);
  assert.equal(match({ ...film, originalDate: "1996-10-01" }), undefined);
  assert.equal(match({ title: "Winter", originalYear: 1996 }), undefined);
});

test("an oversized programme page is refused rather than read into memory", async (t) => {
  const big = "x".repeat(3 * 1024 * 1024);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    // The first response states its length; the second streams without one.
    if (calls === 1) return new Response(big, { headers: { "content-length": String(big.length) } });
    return new Response(new Blob([big]).stream());
  });
  const lines = [];
  for (let i = 0; i < 2; i++) {
    const source = feed("https://example.invalid", parseSchedule, { log: (m) => lines.push(m) });
    assert.equal((await source.read()).unavailable, true);
  }
  assert.equal(lines.length, 2);
  for (const line of lines) assert.match(line, /larger than 2097152 bytes/);
});
