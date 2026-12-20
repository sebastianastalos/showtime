import assert from "node:assert/strict";
import test from "node:test";
import { feed, parseSchedule, withSchedule, scheduleMatcher, nearbyProgrammes, parseNearby, parseProgramme } from "../src/sources.mjs";

const VENUES = parseNearby("Picture House | https://picture.example/whats-on | https://picture.example/films/; Road Cinema | https://road.example/ | https://road.example/film/");
const date = '<div class="release-date-row"><p>Friday 5 February 2027</p></div>';

test("nearby programmes merge duplicate titles and retain only venue film links", async (t) => {
  const a = '<h4 class="title"><a href="https://picture.example/films/one">One&#039;s Day<div>12A</div></a></h4>';
  const b = '<h3><a href="https://road.example/film/Ones-Day/">One’s Day</a></h3>';
  t.mock.method(globalThis, "fetch", async (url) => new Response(url.includes("picture") ?
    a + a + a.replace("picture.example", "example.invalid") + '<h2><a href="https://picture.example/films/">All films</a></h2>' :
    b + b.replace("/film/", "/booknow/") + '<p><a href="https://road.example/film/Not-A-Heading/">Not a heading</a></p>'));
  const nearby = nearbyProgrammes(VENUES, { area: "Exampleton" });
  await nearby.refresh();
  const { area, titles, missing } = nearby.listings();
  assert.equal(area, "Exampleton");
  assert.deepEqual(missing, []);
  assert.equal(titles.length, 1);
  assert.deepEqual(titles[0].venues.map((v) => v.name), ["Picture House", "Road Cinema"]);
});

test("one unavailable venue does not hide the other venue's programme", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => new Response(url.includes("picture") ?
    '<h4><a href="https://www.picture.example/films/example">Example</a></h4>' : "unavailable"));
  const nearby = nearbyProgrammes(VENUES, { log: () => {} });
  await nearby.refresh();
  assert.deepEqual(nearby.listings().missing, ["Road Cinema"]);
  assert.equal(nearby.listings().titles.length, 1);
  assert.equal(nearby.listings().area, null);
});

test("nearby cinemas are read from configuration, and a malformed entry is refused", () => {
  assert.deepEqual(parseNearby(""), []);
  assert.deepEqual(parseNearby(undefined), []);
  assert.deepEqual(VENUES.map((v) => v.name), ["Picture House", "Road Cinema"]);
  assert.equal(VENUES[1].prefix, "https://road.example/film/");
  assert.throws(() => parseNearby("Picture House | not a url | https://picture.example/films/"));
  assert.throws(() => parseNearby("Only a name"));
  assert.deepEqual(parseProgramme('<h3><a href="https://road.example/film/x?y=1">X</a></h3>', "https://road.example/film/"), []);
});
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
  const film = { title: "Winter", originalYear: 1996, anniversary: 30, anniversaryDate: "2026-12-20" };
  const result = withSchedule({ films: [film] }, { rows }, "2026-12-01");
  assert.equal(result.films[0].distribution, rows[0]);
  assert.deepEqual(result.returns, []);
  const match = scheduleMatcher(rows);
  assert.equal(match({ title: "Winter", originalYear: 1996, originalDate: "1996-12-20" }), rows[0]);
  assert.equal(match({ ...film, anniversary: 25 }), undefined);
  assert.equal(match({ ...film, anniversaryDate: "2026-10-01" }), undefined);
  assert.equal(match({ title: "Winter", originalYear: 1996 }), undefined);
});

test("programme parsing stays linear on crafted markup", () => {
  const crafted = [
    "<h1><a " + ' href="a'.repeat(40_000),
    "<h1 ".repeat(40_000),
    "<h1><a href=\"".repeat(40_000),
    "<h2>" + "<a ".repeat(40_000),
    "<h1><a " + "href=\"".repeat(40_000) + ">x",
  ];
  for (const html of crafted) {
    const start = performance.now();
    assert.deepEqual(parseProgramme(html, "https://road.example/film/"), []);
    assert.ok(performance.now() - start < 100, `took ${performance.now() - start} ms`);
  }
});

test("programme links keep their attributes' order and ignore headings without a link", () => {
  const html = '<h2 class="x"><a class="card" data-id="3" href="https://road.example/film/one/" title="One">One</a></h2>' +
    '<h3><a name="anchor">Two</a></h3><h4>\n  <a href="https://road.example/film/three/">Three &amp; Four</a></h4>';
  assert.deepEqual(parseProgramme(html, "https://road.example/film/"), [
    { url: "https://road.example/film/one/", title: "One" },
    { url: "https://road.example/film/three/", title: "Three & Four" },
  ]);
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
