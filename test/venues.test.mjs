// Other cinemas. Every venue, film and address here is invented.
import assert from "node:assert/strict";
import { businessDate } from "../src/dates.mjs";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startServer } from "../src/server.mjs";
import { createShowtimes } from "../src/showtimes.mjs";
import { aspectOf, createVenues, dateFor, listingsEvery, loadVenues, logoCss, londonTime, mergeDays, mergeProgrammes, parseBoxoffice, parseGlitterfish, parseJacro, parseSpektrix, readTitle, whereShowing } from "../src/venues.mjs";

const log = () => {};
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 90 10"><path d="M0 0h90v10z"/></svg>';
const CONFIG = {
  odeon: { logo: "odeon.svg", wordmark: true },
  cinemas: [
    { name: "Grand Chain", type: "boxoffice", url: "https://grand.example", site: "X1", logo: "grand.svg", wordmark: true, events: ["mystery"] },
    { name: "The Picture House", short: "Picture House", type: "spektrix", url: "https://picture.example/whats-on/", exclude: ["quiz"] },
    { name: "Road Cinema", type: "jacro", url: "https://road.example/" },
  ],
};
async function folder(t, config = CONFIG) {
  const dir = await mkdtemp(join(tmpdir(), "showtime-venues-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "logos"));
  for (const name of ["odeon.svg", "grand.svg"]) await writeFile(join(dir, "logos", name), SVG);
  const file = join(dir, "cinemas.json");
  await writeFile(file, JSON.stringify(config));
  return file;
}

const boxShow = (startsAt, id, { tags = [], rate = null } = {}) => ({
  startsAt, tags, screen: { name: "3" }, occupancy: { rate }, data: { ticketing: [{ urls: [`https://tickets.example/startticketing/1-${id}/seats`] }] },
});
const spektrix = (days) => days.map(([id, films]) => `<div id="${id}">` + films.map(([slug, title, ref, time, cert = "15", still]) =>
  `${still ? `<img class="x" src="${still}">` : ""}<a class="x" href="https://picture.example/films/${slug}">\n ${title}</a><button @click="$event.stopPropagation(), $dispatch('booking', { eventID: 'E1', instanceID: ${ref}, event: '${title}', certificate: '${cert}' })">\n${time}</button><i x-data="availabilityBadge('${ref}ABC')"></i>`).join("") + "</div>").join("");
const jacro = (href, title, buttons) => `<h3><a href="${href}">${title}</a></h3><p>About it...</p><span class="certificate">PG</span> 100 mins ${buttons}`;

test("cinemas come from a private file, and a mistake in it is reported", async (t) => {
  assert.equal(await loadVenues(join(tmpdir(), "no-such-folder", "cinemas.json")), null);
  assert.equal(await loadVenues(await folder(t, { cinemas: [] })), null);
  const { main, venues, logos } = await loadVenues(await folder(t));
  assert.equal(main.aspect, 9);
  assert.deepEqual(venues.map((v) => [v.id, v.short]), [["grand-chain", "Grand Chain"], ["the-picture-house", "Picture House"], ["road-cinema", "Road Cinema"]]);
  assert.deepEqual([...logos.keys()], ["odeon.svg", "grand.svg"]);
  const bad = async (cinemas, message) => assert.rejects(loadVenues(await folder(t, { cinemas })), message);
  await bad([{ type: "jacro", url: "https://road.example" }], /needs a name/);
  await bad([{ name: "Road", type: "other", url: "https://road.example" }], /needs a type/);
  await bad([{ name: "Road", type: "jacro", url: "file:///etc/passwd" }], /needs a url/);
  await bad([{ name: "Grand", type: "boxoffice", url: "https://grand.example" }], /needs a site id/);
  await bad([{ name: "Road", type: "jacro", url: "https://road.example", colours: ["red;}", "#ffffff"] }], /needs "colours"/);
  await bad([{ name: "Road", type: "jacro", url: "https://road.example" }, { name: "road", type: "jacro", url: "https://road.example" }], /same name/);
  await bad([{ name: "Road", type: "jacro", url: "https://road.example", logo: "road.html" }], /must be an SVG/);
  await bad([{ name: "Road", type: "jacro", url: "https://road.example", at: [91, 0] }], /latitude, longitude/);
});

test("logos are sized to the same area whatever their shape", () => {
  assert.equal(aspectOf("a.svg", Buffer.from(SVG)), 9);
  const png = Buffer.alloc(30);
  png.writeUInt32BE(200, 16);
  png.writeUInt32BE(100, 20);
  assert.equal(aspectOf("a.PNG", png), 2);
  assert.equal(logoCss([{ id: "a", logo: "a b.svg", aspect: 4 }, { id: "none" }]), '.cin-a{--logo:url("/logos/a%20b.svg");--w:2.000;--h:0.500;--pw:32.0px;--ph:8.0px}\n');
  assert.match(logoCss([{ id: "b", logo: "b.svg", aspect: 10, initial: 0.1 }]), /--pw:18.0px;--ph:18.0px/); // a map pin shows its first letter
  assert.match(logoCss([{ id: "c", logo: "c.svg", aspect: 1, colours: ["#ffffff", "#210b3b"] }]), /--ink:#ffffff;--ground:#210b3b/);
  assert.match(logoCss([{ id: "d", logo: "d.svg", aspect: 1, colours: ["#000000"] }]), /--fill:var\(--logo\).*--mask:none.*--ground:#000000/); // drawn as it is
  assert.match(logoCss([{ id: "e", logo: "e.svg", aspect: 4, pin: { name: "star.svg", aspect: 1 } }]), /--pw:20.0px;--ph:20.0px\}\n\.badge \.cin-e\{--logo:url\("\/logos\/star\.svg"\)\}/);
});

test("dates without a year take it from the weekday, and times follow British Summer Time", () => {
  assert.equal(dateFor("Sat", 2, "Jan", "2026-12-21"), "2027-01-02");
  assert.equal(dateFor("Sunday", "20", "December", "2026-12-21"), "2026-12-20"); // yesterday still counts
  assert.equal(dateFor("Mon", 31, "Feb", "2026-12-21"), null);
  assert.equal(dateFor("Xyz", 1, "Jan", "2026-12-21"), null);
  assert.equal(londonTime("2027-01-05T19:00:00"), "2027-01-05T19:00:00+00:00");
  assert.equal(londonTime("2027-07-05T19:00"), "2027-07-05T19:00:00+01:00");
  assert.equal(londonTime("soon"), null);
});

test("London times get the right offset either side of a clock change", () => {
  for (const [local, offset] of [
    ["2027-03-27T19:00", "+00:00"],
    ["2027-03-28T00:59", "+00:00"],
    ["2027-03-28T01:00", "+00:00"], // the clocks skip 01:00 to 01:59
    ["2027-03-28T01:30", "+00:00"],
    ["2027-03-28T01:59", "+00:00"],
    ["2027-03-28T02:00", "+01:00"],
    ["2027-03-28T19:00", "+01:00"],
    ["2027-10-30T19:00", "+01:00"],
    ["2027-10-31T00:59", "+01:00"],
    ["2027-10-31T01:30", "+00:00"], // happens twice: the second one
    ["2027-10-31T02:00", "+00:00"],
    ["2027-10-31T19:00", "+00:00"],
  ]) assert.equal(londonTime(local), `${local}:00${offset}`);
});

test("the Boxoffice platform's schedule becomes films with formats, access and fullness", () => {
  const films = parseBoxoffice({
    7: { "2027-01-05": [boxShow("2027-01-05T19:00:00", 11, { tags: ["Auditorium.IMAX", "Format.Projection.3D", "Showtime.Accessibility.AudioDescription"], rate: 81.6 }), boxShow("2027-01-05T21:00:00", 12, { rate: 100 })] },
    8: { "2027-01-05": [{ startsAt: "2027-01-05T19:00:00", tags: [], data: {} }] }, // can't be booked
    9: { "2027-01-05": [boxShow("2027-01-05T19:00:00", 13)] }, // no details for it
  }, [{ id: "7", title: "Big &amp; Small", runtime: 7260, certificate: "12A" }, { id: "8", title: "Unbookable" }]);
  assert.equal(films.length, 1);
  assert.deepEqual([films[0].title, films[0].runtime, films[0].certificate], ["Big & Small", 121, "12A"]);
  const [a, b] = films[0].showings;
  assert.deepEqual([a.ref, a.format, a.kinds, a.features, a.pct, a.soldOut, a.screen], ["1-11", "IMAX", ["3D"], ["audio-described"], 82, false, "Screen 3"]);
  assert.equal(b.soldOut, true);
});

test("a cinema's own poster is read from its programme", () => {
  const [box] = parseBoxoffice({ 7: { a: [boxShow("2027-01-05T19:00:00", 11)] } }, [{ id: 7, title: "One", poster: "https://pictures.example/a.jpg" }]);
  assert.equal(box.poster, "https://pictures.example/a.jpg");
  for (const poster of [undefined, "http://pictures.example/a.jpg", "https://127.0.0.1/a.jpg", "https://localhost/a.jpg", "file:///a.jpg"]) {
    assert.equal(parseBoxoffice({ 7: { a: [boxShow("2027-01-05T19:00:00", 11)] } }, [{ id: 7, title: "One", poster }])[0].poster, null);
  }
  const page = parseSpektrix(spektrix([["today", [["one", "One", 101, "18:15", "15", "https://pictures.example/It&#039;s.webp"], ["two", "Two", 102, "20:00"]]]]), { url: "https://picture.example/whats-on/", today: "2027-01-01" });
  assert.deepEqual(page.map((f) => f.still), ["https://pictures.example/It's.webp", null]);
  const button = '<a class="perfbtn" href="https://road.example/book/5">20:00</a>';
  const road = parseJacro(`<a href="/one"> <img id="p" src="https://pictures.example/1.jpg"> </a>${jacro("/one", "One", `Today: ${button}`)}${jacro("/two", "Two", `Today: ${button}`)}`, { url: "https://road.example/", today: "2027-01-01" });
  assert.deepEqual(road.map((f) => f.poster), ["https://pictures.example/1.jpg", null]);
});

test("a Spektrix listing gives each showing its own booking link and seat id", () => {
  const films = parseSpektrix(spektrix([
    ["today", [["one", "One", 101, "18:15"]]],
    ["sat-2-jan", [["one", "One", 102, "9:30"], ["two", "Two\\u0026amp; Three", 103, "20:00", ""]]],
  ]), { url: "https://picture.example/whats-on/", today: "2026-12-21" });
  assert.deepEqual(films.map((f) => [f.title, f.certificate, f.url]), [["One", "15", "https://picture.example/films/one"], ["Two& Three", null, "https://picture.example/films/two"]]);
  assert.deepEqual(films[0].showings.map((s) => [s.startsAt, s.bookUrl, s.seatRef]), [
    ["2026-12-21T18:15:00+00:00", "https://picture.example/films/one#101", "101ABC"],
    ["2027-01-02T09:30:00+00:00", "https://picture.example/films/one#102", "102ABC"],
  ]);
});

test("a Glitterfish programme gives each showing its own booking link", () => {
  const show = (BOID, Sort, extra) => ({ BOID, Sort, Url: "", CssClass: "availGreen", FormatDisplay: "2D", ...extra });
  const tags = (...titles) => ({ Collections: titles.map((Title) => ({ Title })) });
  const read = (Schedule) => parseGlitterfish(`'use strict';\nvar data = ${JSON.stringify({ Schedule })};`, { url: "https://light.example/whatson" });
  const films = read([
    { Title: "Salt &amp; Light", Url: "/salt", Cert: "12A", Runtime: "2h 5m", ProgrammeType: 1, Dates: [
      { Key: "20261231", Sessions: [show(undefined, "1000", { CssClass: "past" }), show("11", "1815", tags("Audio Description", "Relaxed Screenings")), show("12", "2430")] },
      { Key: "20270701", Sessions: [show("13", "0930", { CssClass: "availRed", FormatDisplay: "3D" }), show("14", "noon"), show("15", "2000", { Url: "https://tickets.example/15" })] },
    ] },
    { Title: "A Concert", Url: "/concert", Runtime: "50m", ProgrammeType: 3, Dates: [{ Key: "20270102", Sessions: [show("21", "1900", tags("Captioned for hard of hearing"))] }] },
    { Title: "Over", Url: "/over", ProgrammeType: 1, Dates: [{ Key: "20270102", Sessions: [show(undefined, "0900")] }] },
    { Title: "Elsewhere", Url: "//other.example/x", ProgrammeType: 1, Dates: [{ Key: "20270102", Sessions: [show("31", "0900")] }] },
  ]);
  assert.deepEqual(films.map((f) => [f.title, f.url, f.certificate, f.runtime, f.event]), [
    ["Salt & Light", "https://light.example/salt", "12A", 125, false], ["A Concert", "https://light.example/concert", null, 50, true],
  ]);
  assert.deepEqual(films[0].showings.map((s) => [s.ref, s.startsAt, s.bookUrl, s.soldOut]), [
    ["11", "2026-12-31T18:15:00+00:00", "https://light.example/salt#!book/cinema/11", false],
    ["12", "2027-01-01T00:30:00+00:00", "https://light.example/salt#!book/cinema/12", false],
    ["13", "2027-07-01T09:30:00+01:00", "https://light.example/salt#!book/cinema/13", true],
    ["15", "2027-07-01T20:00:00+01:00", "https://tickets.example/15", false],
  ]);
  assert.deepEqual(films[0].showings.map((s) => [s.kinds, s.features]), [[["Relaxed"], ["audio-described"]], [[], []], [["3D"], []], [[], []]]);
  assert.deepEqual(films[1].showings[0].features, ["subtitled"]);
  assert.throws(() => parseGlitterfish("<html>Sorry</html>", { url: "https://light.example/" }), "an error page isn't an empty programme");
});

test("listing pages are parsed in linear time on crafted markup", () => {
  const n = 40_000;
  const crafted = ["<a ".repeat(n), "<a href=\"".repeat(n), "dispatch('booking', {".repeat(n), "dispatch('booking', { event: '".repeat(n), "<h3><a href=\"".repeat(n),
    "<h3>".repeat(n), "Today".repeat(n), "<a class=\"perfbtn".repeat(n), "<span class=\"perfbtn ".repeat(n), "<div id=\"".repeat(n), "Mon 1".repeat(n), "<img ".repeat(n), "<img src=\"https:".repeat(n), `<a href="x">${" ".repeat(n)}`.repeat(3), "<a href=\"x\"> <img ".repeat(n)];
  for (const html of crafted) {
    for (const parse of [parseSpektrix, parseJacro]) {
      const start = performance.now();
      assert.deepEqual(parse(html, { url: "https://road.example/", today: "2027-01-01" }), []);
      const took = performance.now() - start;
      assert.ok(took < 400, `${parse.name} took ${Math.round(took)} ms on ${html.slice(0, 24)}`);
    }
  }
});

test("titles match however a cinema writes them", () => {
  const key = (title) => readTitle(title).key;
  assert.equal(key("Baby Club: Big Film"), key("BIG FILM"));
  assert.equal(key("BIG FILM™ & BIGGER FILM®"), key("Big Film & Bigger Film"));
  assert.equal(readTitle("Toddler Club: Big Film").kind, "Toddler club");
  assert.equal(readTitle("Big Film Pyjama Party").kind, "Pyjama party");
  assert.deepEqual([readTitle("Throwback: Big Film").kind, key("Throwback: Big Film")], ["Throwback", key("Big Film")]);
  assert.equal(key("Big Film (4K Restoration)"), key("Big Film"));
  assert.equal(key("It's a Big Film"), key("Its A Big Film"));
  assert.equal(key("A Band Live Viewing"), key("A Band Live"));
  assert.notEqual(key("Met Opera: Tosca"), key("Royal Ballet and Opera: Tosca")); // two broadcasts of one opera
  assert.equal(readTitle("Met Opera: Tosca").event, true);
});

const now = Date.parse("2027-01-01T12:00:00Z");
const showing = (startsAt, ref, extra = {}) => ({ ref, startsAt, screen: null, format: "Standard", kinds: [], features: [], soldOut: false, bookUrl: `https://tickets.example/${ref}`, pct: null, ...extra });
const listing = (title, showings, extra = {}) => ({ title, url: null, certificate: null, runtime: null, synopsis: "", showings, ...extra });

test("each film appears once however many cinemas show it", () => {
  const local = [{ key: "big film", title: "Big Film", runtime: 120, tmdbId: 1 }, { key: "other name", title: "Other Name", runtime: 90, tmdbId: 2 }];
  const about = new Map([["its foreign name", { tmdbId: 2 }]]);
  const { elsewhere, showings } = mergeProgrammes(local, [
    { id: "grand", films: [listing("BIG FILM", [showing("2027-01-03T19:00:00+00:00", "g1"), showing("2026-12-30T19:00:00+00:00", "past")], { runtime: 118 }), listing("Little Film", [showing("2027-01-05T19:00:00+00:00", "g2")])] },
    { id: "picture", films: [listing("Baby Club: Big Film", [showing("2027-01-02T10:00:00+00:00", "p1")]), listing("Little Film", [showing("2027-01-04T19:00:00+00:00", "p2")], { synopsis: "About it." }),
      listing("Big Film", [showing("2027-01-06T19:00:00+00:00", "p3")], { runtime: 85 }), listing("Its Foreign Name", [showing("2027-01-06T19:00:00+00:00", "p4")])] },
  ], { now, about });
  assert.deepEqual(showings.get("big film").map((s) => [s.id, s.kinds]), [["picture:p1", ["Baby club"]], ["grand:g1", []]]);
  assert.deepEqual(showings.get("other name").map((s) => s.id), ["picture:p4"]); // the same film on TMDB
  const [little, remake] = elsewhere;
  assert.equal(elsewhere.length, 2);
  assert.deepEqual([little.title, little.releaseDate, little.synopsis, little.elsewhere], ["Little Film", "2027-01-04", "About it.", true]);
  assert.equal(remake.runtime, 85); // half an hour shorter: a different film with the same name
  assert.equal(local[0].elsewhere, undefined);
});

test("a film with a live show is the film, and two names for one film elsewhere join up", () => {
  const local = [{ key: "the band + live show", title: "The Band + Live Show", runtime: 150 }];
  const at = (ref) => [showing("2027-01-03T19:00:00+00:00", ref)];
  const { elsewhere, showings } = mergeProgrammes(local, [
    { id: "grand", films: [listing("The Band", at("g1"), { runtime: 105 }), listing("Old Film", at("g2"), { runtime: 100, still: "https://pictures.example/wide.jpg" })] },
    { id: "road", films: [listing("Mr X's Old Film", at("r1"), { runtime: 101, poster: "https://pictures.example/tall.jpg" })] },
  ], { now, about: new Map([["old film", { tmdbId: 5 }], ["mr x's old film", { tmdbId: 5 }]]) });
  assert.deepEqual(showings.get(local[0].key).map((s) => s.id), ["grand:g1"]);
  assert.deepEqual(elsewhere.map((f) => [f.title, f.art, "still" in f]), [["Old Film", "https://pictures.example/tall.jpg", false]]); // a poster beats a still
  assert.equal(showings.get("old film").length, 2);
});

test("a film nobody else has a poster for shows the cinema's own, through this server", async (t) => {
  const file = await folder(t, { cinemas: [CONFIG.cinemas[0]] });
  const lines = [];
  const venues = createVenues(await loadVenues(file), { log: (m) => lines.push(m) });
  const realFetch = globalThis.fetch;
  const year = new Date().getUTCFullYear() + 1;
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);
  const asked = [];
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.hostname === "127.0.0.1") return realFetch(input, options);
    if (url.hostname === "pictures.example") {
      asked.push(url.pathname);
      assert.equal(options.redirect, "error");
      return new Response(url.pathname === "/page.jpg" ? "<script>alert(1)</script>" : jpeg, { headers: { "content-type": "text/html" } });
    }
    const day = (id) => ({ a: [boxShow(`${year}-06-05T19:00:00`, id)] });
    if (url.pathname.endsWith("/schedule")) return Response.json({ X1: { schedule: { 7: day(11), 8: day(12), 9: day(13) } } });
    return Response.json([{ id: 7, title: "Alpha", poster: "https://pictures.example/alpha.jpg" }, { id: 8, title: "Beta", poster: "https://pictures.example/beta.jpg" }, { id: 9, title: "Gamma", poster: "https://pictures.example/page.jpg" }]);
  });
  await venues.refresh();
  const tmdb = { annotate: async (films) => { for (const f of films) Object.assign(f, f.title === "Beta" && { tmdbPoster: "/b.jpg", tmdbId: 2 }); return { lookups: 0 }; } };
  await venues.identify(tmdb, []);
  await venues.identify(tmdb, [{ key: "beta two", title: "Beta Two", tmdbId: 2 }]);
  assert.equal(venues.merge([{ key: "beta two", title: "Beta Two", tmdbId: 2 }]).elsewhere.length, 2, "a film joined through TMDB stays joined");
  const server = startServer({ port: 0, settingsFile: join(file, "..", "settings.json"), status: () => ({ snapshot: { films: [], dates: new Map() } }), log, venues });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const get = (path) => realFetch(`http://127.0.0.1:${server.address().port}${path}`);
  const { films } = await (await get("/api/films")).json();
  const art = Object.fromEntries(films.map((f) => [f.title, f.art]));
  assert.match(art.Alpha, /^\/art\/[0-9a-f]{20}$/);
  assert.equal(art.Beta, undefined); // TMDB has one
  assert.equal(JSON.stringify(films).includes("pictures.example"), false);
  for (let i = 0; i < 2; i++) {
    const res = await get(art.Alpha);
    assert.deepEqual([res.status, res.headers.get("content-type"), (await res.arrayBuffer()).byteLength], [200, "image/jpeg", jpeg.length]);
  }
  assert.equal((await get(art.Gamma)).status, 404); // not a picture, whatever its name says
  assert.equal((await get("/art/0123456789abcdef0123")).status, 404);
  assert.deepEqual(asked, ["/alpha.jpg", "/page.jpg"]);
  assert.deepEqual(lines, ["a cinema's poster couldn't be read: not a picture"]);
});

test("showings join ODEON's days, and a night showing stays on the evening it belongs to", () => {
  const others = [showing("2027-01-02T00:30:00+00:00", "late", { venue: "grand", id: "grand:late", pct: 40 }), showing("2027-01-03T18:00:00+00:00", "x", { venue: "picture", id: "picture:x", pct: 90, left: 4 })];
  const days = mergeDays([{ date: "2027-01-01", showtimes: [{ id: "1", startsAt: "2027-01-01T20:00:00Z" }] }], others);
  assert.deepEqual(days.map((d) => [d.date, d.showtimes.map((s) => [s.venue, s.seat])]), [
    ["2027-01-01", [["odeon", undefined], ["grand", { pct: 40 }]]], ["2027-01-03", [["picture", { pct: 90, available: 4 }]]],
  ]);
  assert.deepEqual(whereShowing(["2027-01-01"], others), { odeon: ["2027-01-01", "2027-01-01"], grand: ["2027-01-01", "2027-01-01"], picture: ["2027-01-03", "2027-01-03"] });
});

test("the page gets one list with every cinema, and an outage keeps the last times", async (t) => {
  const seen = [];
  const down = new Set();
  const year = new Date().getUTCFullYear() + 1;
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.hostname === "127.0.0.1") return realFetch(input, options);
    seen.push(url.href);
    if (down.has(url.hostname)) return new Response("down", { status: 503 });
    if (url.pathname.endsWith("/schedule")) return Response.json({ X1: { schedule: { 7: { a: [boxShow(`${year}-06-05T19:00:00`, 11, { rate: 30 })] }, 8: { a: [boxShow(`${year}-06-05T20:00:00`, 12)] } } } });
    if (url.pathname.endsWith("/movies")) return Response.json([{ id: 7, title: "ALPHA", runtime: 6000 }, { id: 8, title: "Mystery Night" }]);
    if (url.pathname === "/api/instances/availability") return Response.json({ "101ABC": { capacity: 50, seats: 10 } });
    if (url.hostname === "picture.example") return new Response(spektrix([["tomorrow", [["only", "Only Here", 101, "18:15"], ["q", "Film Quiz", 102, "20:00"]]]]));
    return new Response("nothing"); // Road Cinema's page has changed
  });
  const file = await folder(t);
  const lines = [];
  const venues = createVenues(await loadVenues(file), { log: (m) => lines.push(m) });
  assert.equal(venues.list("ODEON Example")[1].missing, undefined); // not read yet isn't a failure
  await venues.refresh();
  assert.deepEqual(lines, ["Road Cinema: couldn't read the programme: no showings found"]);
  const snapshot = { cinema: "ODEON Example", siteIds: ["1"], films: [{ key: "alpha", title: "Alpha", releaseDate: "2099-01-01", runtime: 100 }], dates: new Map([["alpha", ["2099-01-02"]]]), filmIds: new Map([["alpha", ["a1"]]]) };
  let odeonDown = false;
  const server = startServer({ port: 0, settingsFile: join(file, "..", "settings.json"), status: () => ({ snapshot }), log, venues,
    showtimes: async () => { if (odeonDown) throw new Error("offline"); return { days: [{ date: "2099-01-02", showtimes: [{ id: "a1-1", startsAt: "2099-01-02T19:00:00Z" }] }], more: false }; } });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const get = (path) => realFetch(`http://127.0.0.1:${server.address().port}${path}`);
  const json = async (path) => (await get(path)).json();

  const { films, cinemas } = await json("/api/films");
  assert.deepEqual(cinemas.map((c) => [c.id, Boolean(c.missing)]), [["odeon", false], ["grand-chain", false], ["the-picture-house", false], ["road-cinema", true]]);
  const alpha = films.find((f) => f.key === "alpha");
  assert.deepEqual([alpha.firstDate, alpha.lastDate, Object.keys(alpha.at)], [`${year}-06-05`, "2099-01-02", ["odeon", "grand-chain"]]);
  const only = films.find((f) => f.title === "Only Here");
  assert.deepEqual([only.status, only.elsewhere], ["bookable", true]);
  assert.equal(films.find((f) => f.title === "Mystery Night").event, true);
  assert.equal(films.some((f) => /quiz/i.test(f.title)), false);

  const times = await json("/api/showtimes?key=alpha");
  assert.deepEqual(times.days.flatMap((d) => d.showtimes.map((s) => s.venue)), ["grand-chain", "odeon"]);
  assert.deepEqual((await json(`/api/showtimes?key=${encodeURIComponent(only.key)}`)).days[0].showtimes[0].seat, { pct: 80, available: 10 });
  odeonDown = true;
  const partial = await json("/api/showtimes?key=alpha");
  assert.deepEqual([partial.missing, partial.days.length], [["odeon"], 1]);

  const css = await get("/cinemas.css");
  assert.match(css.headers.get("content-type"), /text\/css/);
  assert.match(await css.text(), /^\.cin-odeon\{[^}]+\}\n\.cin-grand-chain\{[^}]+\}\n$/);
  assert.equal((await get("/logos/grand.svg")).headers.get("content-type"), "image/svg+xml");
  for (const path of ["/logos/other.svg", "/logos/..%2Fcinemas.json", "/logos/%2e%2e/settings.json"]) assert.equal((await get(path)).status, 404);
  for (const path of ["/logos/%ZZ", "/logos/%", "/logos/%E0%A4%A"]) assert.equal((await get(path)).status, 400, path);
  for (const path of ["/art/%ZZ", "/%ZZ", "/api/%ZZ"]) assert.equal((await get(path)).status, 404, path);

  // Two hours on, a site that's down keeps its last times; each is asked once.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 2.1 * 3600_000 });
  down.add("grand.example");
  const before = seen.length;
  await venues.refresh();
  assert.equal(seen.slice(before).filter((u) => u.includes("grand.example")).length, 1);
  const grand = venues.list("").find((c) => c.id === "grand-chain");
  assert.deepEqual([grand.stale, grand.missing], [true, undefined]);
  assert.equal(venues.merge(snapshot.films).showings.get("alpha").length, 1);
});

test("without a cinemas file the page is ODEON alone", async (t) => {
  const server = startServer({ port: 0, settingsFile: join(tmpdir(), "showtime-none", "settings.json"), status: () => ({ snapshot: null }), log });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const res = await fetch(`http://127.0.0.1:${server.address().port}/cinemas.css`);
  assert.deepEqual([res.status, await res.text()], [200, ""]);
});

test("a cinema's own programme, one day at a time", async (t) => {
  const file = await folder(t, { odeon: { at: [10.5, 20.25] }, cinemas: [CONFIG.cinemas[0]] });
  await writeFile(join(file, "..", "map.json"), '{"v":1}');
  const venues = createVenues(await loadVenues(file), { log });
  const realFetch = globalThis.fetch;
  const year = new Date().getUTCFullYear() + 1;
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.hostname === "127.0.0.1") return realFetch(input, options);
    if (url.pathname.endsWith("/schedule")) return Response.json({ X1: { schedule: { 7: { a: [boxShow(`${year}-06-05T19:00:00`, 11), boxShow(`${year}-06-06T18:00:00`, 13)] }, 8: { a: [boxShow(`${year}-06-05T20:00:00`, 12)] } } } });
    return Response.json([{ id: 7, title: "ALPHA", runtime: 6000 }, { id: 8, title: "Beta", runtime: 6000 }]);
  });
  await venues.refresh();
  const showing = (id, filmId, startsAt) => ({ id, filmId, attributeIds: [], schedule: { startsAt } });
  const asked = [];
  const today = businessDate();
  const showtimes = createShowtimes(() => ({ showtimes: async (date) => {
    asked.push(date);
    if (date === "2099-01-03") throw Object.assign(new Error("HTTP 404"), { status: 404 });
    // Everything today has started; one listed film has no times on the second.
    return { showtimes: date === today ? [showing("s0", "a1", "2001-01-01T12:00:00Z")] : [showing("s2", "a2", "2099-01-02T21:00:00Z"), showing("s1", "a1", "2099-01-02T19:00:00Z"), showing("s3", "zz", "2099-01-02T10:00:00Z")] };
  } }));
  const snapshot = {
    cinema: "ODEON Example", siteIds: ["1"], films: [{ key: "alpha", title: "Alpha", releaseDate: "2099-01-01", runtime: 100 }],
    dates: new Map([["alpha", ["2001-01-01", today, "2099-01-02", "2099-01-03"]], ["gone", ["2099-01-02"]]]), filmIds: new Map([["alpha", ["a1", "a2"]], ["gone", ["g1"]]]),
  };
  const server = startServer({ port: 0, settingsFile: join(file, "..", "settings.json"), status: () => ({ snapshot }), log, venues, showtimes });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const get = (path) => realFetch(`http://127.0.0.1:${server.address().port}${path}`);
  const json = async (path) => (await get(path)).json();

  const { cinemas, map } = await json("/api/films");
  assert.deepEqual([cinemas[0].at, map, await json("/map.json")], [[10.5, 20.25], true, { v: 1 }]);

  const grand = await json("/api/programme?cinema=grand-chain");
  assert.deepEqual(grand.days, [{ date: `${year}-06-05`, films: ["alpha", "beta"] }, { date: `${year}-06-06`, films: ["alpha"] }]);
  assert.deepEqual([grand.date, grand.films.map((f) => [f.key, f.showtimes.length])], [`${year}-06-05`, [["alpha", 1], ["beta", 1]]]);
  assert.equal(grand.films[0].showtimes[0].bookUrl.startsWith("https://tickets.example/"), true);
  assert.deepEqual((await json(`/api/programme?cinema=grand-chain&date=${year}-06-06`)).films.map((f) => f.key), ["alpha"]);
  assert.deepEqual(asked, [], "another cinema's programme never asks ODEON");

  const odeon = await json("/api/programme?cinema=odeon");
  assert.deepEqual(odeon.days.map((d) => d.date), ["2099-01-02", "2099-01-03"], "a day with nothing left to start isn't offered");
  assert.deepEqual([odeon.date, odeon.films.map((f) => [f.key, f.showtimes.map((s) => s.id)])], ["2099-01-02", [["alpha", ["s1", "s2"]]]]);
  assert.deepEqual(asked, [today, "2099-01-02"]);
  await json("/api/programme?cinema=odeon&date=2099-01-02");
  assert.equal(asked.length, 2, "a day already read isn't asked for again");
  const lost = await json("/api/programme?cinema=odeon&date=2099-01-03");
  assert.deepEqual([lost.failed, lost.films], [true, [{ key: "alpha", showtimes: null }]]);
  assert.deepEqual((await json(`/api/programme?cinema=odeon&date=${today}`)).days[0], { date: today, films: [] }, "unless it was asked for");
  assert.equal((await get("/api/programme?cinema=nowhere")).status, 404);
});

test("the listings service is read page by page, seldom, and its last answer survives a restart", async (t) => {
  const file = await folder(t, { cinemas: [{ name: "Distant Chain", type: "showtimes", url: "https://distant.example", site: "7", exclude: ["quiz"] }] });
  const cacheFile = join(file, "..", "cinemas-cache.json");
  await assert.rejects(loadVenues(await folder(t, { cinemas: [{ name: "Distant", type: "showtimes", url: "https://distant.example", site: "X1" }] })), /showtimes-api\.com id/);
  const show = (id, film_ids, time, more = {}) => ({ id, film_ids, starts_at: `2099-07-05T${time}:00+01:00`, sold_out: false, booking_link: `https://tickets.example/${id}`, auditorium: "4", audio_languages: ["eng"], subtitle_languages: [], ...more });
  const pages = [
    [show(1, [10], "19:00"), show(2, [10], "20:00", { auditorium: "IMAX", sold_out: true })],
    [show(3, [10, 11], "12:00", { subtitle_languages: ["eng"] }), show(4, [11], "13:00", { booking_link: null }), show(5, [12], "13:00"), show(6, [99], "13:00")],
  ];
  const asked = [];
  let status = 200;
  t.mock.method(globalThis, "fetch", async (input, { headers }) => {
    const url = new URL(input);
    asked.push([url.pathname, url.searchParams.get("cursor"), headers.authorization]);
    if (status !== 200) return new Response("", { status });
    if (url.pathname === "/v5/films") return Response.json({ data: [{ id: 10, title: "Alpha", runtime: 100, tmdb_id: 5 }, { id: 11, title: "Beta", runtime: 90, tmdb_id: 6 }, { id: 12, title: "Film Quiz", runtime: null }], meta: { next_cursor: null } });
    const second = url.searchParams.has("cursor");
    return Response.json({ data: pages[second ? 1 : 0], meta: { next_cursor: second ? null : "next" } });
  });
  const start = async (token = "secret") => createVenues(await loadVenues(file), { log, token, cacheFile, gap: 0 });

  const without = await start("");
  await without.refresh();
  assert.deepEqual([asked.length, without.list("")[1].missing], [0, true], "without a token it asks for nothing");

  const venues = await start();
  await venues.refresh();
  assert.deepEqual(asked, [["/v5/films", null, "Bearer secret"], ["/v5/showtimes", null, "Bearer secret"], ["/v5/showtimes", "next", "Bearer secret"]]);
  const { showings, elsewhere } = venues.merge([]);
  assert.deepEqual(elsewhere.map((f) => [f.title, f.listedId]).sort(), [["Alpha & Beta", null], ["Alpha", 5]], "a double bill isn't either film");
  assert.deepEqual(showings.get("alpha").map((s) => [s.screen, s.format, s.soldOut, s.bookUrl]), [["Screen 4", "Standard", false, "https://tickets.example/1"], ["IMAX", "IMAX", true, "https://tickets.example/2"]]);
  await venues.showings("alpha", []);
  await venues.refresh();
  assert.equal(asked.length, 3, "opening a film or checking again doesn't spend the allowance");

  const again = await start();
  assert.equal((await again.refresh()).length, 1, "a restored programme still needs identifying");
  assert.deepEqual([asked.length, [...again.merge([]).showings.keys()].length], [3, 2]);

  const now = Date.now();
  t.mock.method(Date, "now", () => now + 13 * 3600_000);
  status = 429;
  await again.refresh();
  await again.refresh();
  assert.equal(asked.length, 4, "a refusal is left alone for hours");
  assert.deepEqual([again.list("")[1].stale, again.list("")[1].missing], [true, undefined]);
  assert.equal(JSON.stringify(await again.showings("alpha", [])).includes("secret"), false);
});

test("several cinemas share the listings service's week", () => {
  const spent = (requests) => listingsEvery(requests).reduce((sum, every, i) => sum + (requests[i] * 7 * 24 * 3600_000) / every, 0);
  const hours = (requests) => listingsEvery(requests).map((every) => Math.round(every / 3600_000));
  assert.deepEqual(hours([10]), [12], "one short programme is read twice a day");
  assert.deepEqual(hours([10, 22, 4]), [24, 45, 24], "the longest waits; the others don't");
  assert.deepEqual(hours([0, 0]), [24, 24], "nothing is known before the first read");
  for (const requests of [[30], [10, 22, 4], [22, 22, 22], [40, 40]]) assert.ok(spent(requests) <= 180.001, `${requests} stays inside the allowance`);
});

test("a long programme that can't be read when its turn comes keeps its times", async (t) => {
  const file = await folder(t, { cinemas: ["8", "9"].map((site) => ({ name: `Chain ${site}`, type: "showtimes", url: "https://distant.example", site })) });
  const cacheFile = join(file, "..", "cinemas-cache.json");
  // 40 requests each, so either is read every three days or so.
  const saved = (site, hours) => ({ site, at: Date.now() - hours * 3600_000, requests: 40, films: [{ title: `Film ${site}`, runtime: 90, showings: [{ ref: site, startsAt: "2099-07-05T19:00:00+01:00", format: "Standard", kinds: [], features: [], soldOut: false, bookUrl: "https://tickets.example/1", pct: null }] }] });
  await writeFile(cacheFile, JSON.stringify({ "chain-8": saved("8", 80), "chain-9": saved("9", 160) }));
  let asked = 0;
  t.mock.method(globalThis, "fetch", async () => (asked++, new Response("", { status: 429 })));
  const venues = createVenues(await loadVenues(file), { log, token: "secret", cacheFile, gap: 0 });
  await venues.refresh();
  await venues.refresh();
  assert.equal(asked, 2, "both were due, and neither is asked for again at once");
  assert.deepEqual([...venues.merge([]).showings.keys()], ["film 8"], "only one far too old is dropped");
});

test("IMAX 70mm cinemas give a film their times and nothing else", async (t) => {
  const imax = [
    { name: "Far Screen", place: "Farville", type: "showtimes", url: "https://far.example", site: "8", screen: "^imax" },
    { name: "Big Screen", type: "showtimes", url: "https://big.example", site: "9" },
  ];
  await assert.rejects(loadVenues(await folder(t, { imax: [{ ...imax[0], type: "jacro" }] })), /imax 1.*type showtimes/);
  const file = await folder(t, { imax });
  const show = (id, film_ids, auditorium, more = {}) => ({ id, film_ids, starts_at: `2099-07-0${id}T19:00:00+01:00`, sold_out: false, booking_link: `https://tickets.example/${id}`, auditorium, ...more });
  const fetchReal = globalThis.fetch;
  let busy = 0;
  t.mock.method(globalThis, "fetch", async (input) => {
    assert.equal(++busy, 1, "one request at a time");
    await new Promise((r) => setTimeout(r, 1));
    busy--;
    const url = new URL(input);
    if (url.pathname === "/v5/films") return Response.json({ data: [{ id: 10, title: "Alpha", runtime: 100 }, { id: 11, title: "Only There", runtime: 90 }], meta: {} });
    return Response.json({ data: url.searchParams.get("cinema_id") === "8"
      ? [show(1, [10], "Screen 4"), show(2, [10], "IMAX 1")]
      : [show(3, [10], null, { sold_out: true }), show(4, [11], null)], meta: {} });
  });
  const venues = createVenues(await loadVenues(file), { log, token: "secret", gap: 0 });
  await venues.refresh();
  const alpha = { key: "alpha", title: "Alpha", runtime: 100 };
  assert.deepEqual([venues.merge([alpha]).elsewhere, venues.merge([alpha]).showings.size, venues.list("").length], [[], 0, 1], "they aren't among the other cinemas");
  const { film, cinemas } = venues.imaxProgramme([alpha]).find((row) => row.film.title === "Alpha");
  assert.equal(film.key, "alpha");
  assert.deepEqual(cinemas.map((c) => [c.name, c.place, c.showtimes.map((s) => [s.id, s.soldOut])]), [
    ["Far Screen", "Farville", [["far-screen:2", false]]], // its other screens are left out
    ["Big Screen", null, [["big-screen:3", true]]],
  ]);

  const settingsFile = join(file, "..", "settings.json");
  await writeFile(settingsFile, JSON.stringify({ following: [{ tmdbId: 5, title: "Only There", releaseDate: "2099-07-01" }] }));
  const snapshot = { cinema: "ODEON Example", checkedAt: "x", films: [{ ...alpha, releaseDate: "2099-07-01" }, { key: "beta", title: "Beta", releaseDate: "2099-07-01" }], dates: new Map() };
  const server = startServer({ port: 0, settingsFile, status: () => ({ snapshot }), log, venues });
  t.after(() => server.close());
  await new Promise((r) => server.once("listening", r));
  const json = async (path) => (await fetchReal(`http://localhost:${server.address().port}${path}`)).json();
  const page = await json("/api/films");
  assert.deepEqual(page.films.map((f) => [f.key, f.imax, f.status]), [["alpha", true, "upcoming"], ["beta", undefined, "upcoming"]], "nor do they make a film count as on sale");
  assert.deepEqual([page.cinemas, page.imax], [undefined, ["alpha", "tmdb:5"]]);
  assert.equal((await json("/api/imax?key=tmdb:5")).cinemas[0].showtimes.length, 1);
  assert.deepEqual(await json("/api/imax?key=nothing"), { cinemas: [] });
});

test("the IMAX 70mm page lists everything on there, soonest first", async (t) => {
  const file = await folder(t, { imax: [
    { name: "Far Screen", place: "Farville", type: "showtimes", url: "https://far.example", site: "8" },
    { name: "Big Screen", type: "showtimes", url: "https://big.example", site: "9" },
    { name: "Quiet Screen", type: "showtimes", url: "https://quiet.example", site: "10", screen: "^imax" },
  ] });
  const show = (day, film, more = {}) => ({ id: day, film_ids: [film], starts_at: `2099-07-0${day}T19:00:00+01:00`, sold_out: false, booking_link: `https://tickets.example/${day}`, auditorium: null, ...more });
  const programme = { 8: [show(4, 10), show(5, 12)], 9: [show(6, 10), show(3, 10, { sold_out: true }), show(2, 11, { sold_out: true })], 10: [] };
  const fetchReal = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    if (url.pathname === "/v5/films") return Response.json({ data: [{ id: 10, title: "Alpha", runtime: 100 }, { id: 11, title: "Only There", runtime: 90 }, { id: 12, title: "Unmatched", runtime: 80 }], meta: {} });
    return Response.json({ data: programme[url.searchParams.get("cinema_id")], meta: {} });
  });
  const venues = createVenues(await loadVenues(file), { log, token: "secret", gap: 0 });
  assert.deepEqual(venues.imaxCinemas().map((c) => c.checkedAt), [null, null, null]);
  await venues.refresh();
  const alpha = { key: "alpha", title: "Alpha", runtime: 100, releaseDate: "2099-07-01" };
  const outline = () => venues.imaxProgramme([alpha]).map(({ film, cinemas }) => [film.key, cinemas.map((c) => [c.id, c.showtimes.map((s) => s.id)])]);
  const onlyThere = ["big-screen", ["big-screen:2"]];
  const rest = [["alpha", [["far-screen", ["far-screen:4"]], ["big-screen", ["big-screen:3", "big-screen:6"]]]], ["unmatched", [["far-screen", ["far-screen:5"]]]]];
  assert.deepEqual(outline(), [["only there", [onlyThere]], ...rest], "a sold-out showing still counts");
  const asked = [];
  await venues.identify({ annotate: async (films) => {
    for (const f of films) asked.push(f.title), Object.assign(f, f.title === "Only There" && { tmdbId: 5, tmdbPoster: "/o.jpg" });
    return { lookups: 0 };
  } }, [alpha]);
  assert.deepEqual(asked.sort(), ["Alpha", "Only There", "Unmatched"]);
  assert.deepEqual(outline(), [["tmdb:5", [onlyThere]], ...rest], "a TMDB match gives a film the key a star would");

  const settingsFile = join(file, "..", "settings.json");
  const serve = async (venues) => {
    const server = startServer({ port: 0, settingsFile, status: () => ({ snapshot: { films: [alpha], dates: new Map() } }), log, venues });
    t.after(() => server.close());
    await once(server, "listening");
    return async (path) => (await fetchReal(`http://localhost:${server.address().port}${path}`)).json();
  };
  const json = await serve(venues);
  const { cinemas, films } = await json("/api/imax");
  assert.deepEqual(cinemas.map((c) => [c.name, c.place, c.url, c.checkedAt > 0]), [["Far Screen", "Farville", "https://far.example", true], ["Big Screen", null, "https://big.example", true], ["Quiet Screen", null, "https://quiet.example", true]], "one with nothing on is still named");
  assert.deepEqual(films.map((f) => [f.key, f.tmdbId, f.url]), [["tmdb:5", 5, "https://www.themoviedb.org/movie/5"], ["alpha", null, null], ["unmatched", null, null]]);
  const { cinemas: [at], ...film } = films[0];
  assert.deepEqual([film.title, film.runtime, film.tmdbPoster, film.status, film.unidentified], ["Only There", 90, "/o.jpg", "following", undefined]);
  assert.deepEqual(films.map((f) => Boolean(f.unidentified)), [false, false, true], "one nobody can identify has no star");
  assert.deepEqual([at.name, at.showtimes.map((s) => [s.soldOut, s.bookUrl])], ["Big Screen", [[true, "https://tickets.example/2"]]]);
  assert.deepEqual(await json("/api/imax?key=tmdb:5"), { cinemas: [at] }, "it needs no star");
  assert.deepEqual(await json("/api/imax?key=nothing"), { cinemas: [] });
  const page = await json("/api/films");
  assert.deepEqual([page.imax, page.films.map((f) => f.key), page.following], [["tmdb:5", "alpha", "unmatched"], ["alpha"], []], "they add nothing to the listings");

  // How a film is told apart from its namesakes, and joined to what's listed or starred.
  const row = (films, starred) => venues.imaxProgramme(films, starred).find(({ film }) => /Only There/.test(film.title)).film;
  const other = { key: "tmdb:9", tmdbId: 9, title: "Only There" };
  assert.equal(row([], [other]).key, "tmdb:5", "a starred remake isn't this one");
  assert.deepEqual([row([], [{ ...other, key: "mine", tmdbId: 5 }])].map((f) => [f.key, f.runtime]), [["mine", 90]], "a star keeps its own key, and the cinema's details");
  assert.equal(row([{ key: "long cut", tmdbId: 5, title: "Only There", runtime: 160 }]).key, "long cut", "TMDB settles a different length");
  const twice = [{ key: "only there (imax)", tmdbId: 5, title: "Only There (IMAX)", runtime: 90 }, { key: "only there", tmdbId: 5, title: "Only There", runtime: 90 }];
  assert.deepEqual([row(twice).key, row(twice.toReversed()).key], ["only there", "only there"], "the plain listing, in any order");

  const without = await serve(null);
  assert.equal("imax" in await without("/api/films"), false, "so the menu has no entry");
  assert.deepEqual(await without("/api/imax"), { cinemas: [], films: [] });
});
