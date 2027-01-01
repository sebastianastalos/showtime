import test from "node:test";
import assert from "node:assert/strict";
import { anniversaryOf, atCinemas, dayName, displayTitle, dueDate, favouriteGrid, formatRoute, lastShowing, nextShowings, parseRoute, posterUrls, releaseGroups, searchStage, sortFilms } from "../src/ui/booking.js";
import { businessDate, recentSince } from "../src/dates.mjs";

test("routes read pages, periods, searches and film pages from the hash", () => {
  assert.deepEqual(parseRoute(""), { page: "films", period: null, q: "", film: null });
  assert.deepEqual(parseRoute("#favourites"), { page: "favourites", period: null, q: "", film: null });
  assert.deepEqual(parseRoute("#films/2027-01"), { page: "films", period: "2027-01", q: "", film: null });
  assert.deepEqual(parseRoute("#films?q=dune%20part"), { page: "films", period: null, q: "dune part", film: null });
  assert.deepEqual(parseRoute("#horizon/film/tmdb%3A42"), { page: "films", period: "upcoming", q: "", film: "tmdb:42" });
  assert.deepEqual(parseRoute("#imax"), { page: "imax", period: null, q: "", film: null });
  assert.deepEqual(parseRoute("#imax/film/tmdb%3A42"), { page: "imax", period: null, q: "", film: "tmdb:42" });
  assert.deepEqual(parseRoute("#film/a%2Fb%3F%23c"), { page: "films", period: null, q: "", film: "a/b?#c" });
});

test("every film is in one list: showing now, upcoming or re-releases", () => {
  const f = (title, extra) => ({ title, status: "upcoming", releaseDate: "2027-02-05", ...extra });
  const films = [
    f("New"), f("Old, here", { reRelease: true, status: "bookable", firstDate: "2027-01-20" }), f("Old, on now", { reRelease: true, status: "bookable", firstDate: "2027-01-02", showing: true }),
    f("Old, dated", { reRelease: true, status: "following", distribution: { date: "2027-06-01", age: 40 } }), f("Gone", { releaseDate: "2026-11-01" }), f("Old, gone", { reRelease: true, releaseDate: "2026-11-01" }),
  ];
  const lists = sortFilms(films, (x) => Boolean(x.showing), "2027-01-01");
  assert.deepEqual(Object.values(lists).map((list) => list.map((x) => x.title)), [["Old, on now"], ["New"], ["Old, here", "Old, dated"]]);
  assert.deepEqual([anniversaryOf(films[3]), anniversaryOf(f("Moon Saga (50th Anniversary)")), anniversaryOf(films[1])], [40, 50, null]);
});

test("a film released last month that still awaits tickets is in Upcoming, under this month", () => {
  const since = recentSince(Date.parse("2027-01-01T12:00:00Z"));
  assert.equal(since, "2026-12-25");
  const f = (title, releaseDate, extra) => ({ title, status: "upcoming", releaseDate: `${releaseDate}T00:00:00`, ...extra });
  const films = [
    f("Too old", "2026-12-24"), f("Christmas", "2026-12-25"), f("Sunday", "2026-12-27"), f("Old, back", "2026-12-26", { reRelease: true }),
    f("This month", "2027-01-08"), f("Next month", "2027-02-05"),
  ];
  const { now, upcoming, rereleases } = sortFilms(films, () => false, since);
  assert.deepEqual([now.length, rereleases.map((x) => x.title)], [0, ["Old, back"]]);
  const months = [...releaseGroups(upcoming, "2027-01")].map(([ym, list]) => [ym, list.map((x) => x.title)]);
  assert.deepEqual(months, [["2027-01", ["Christmas", "Sunday", "This month"]], ["2027-02", ["Next month"]]]);
});

test("after midnight the day tabs go by the business date until 6am", () => {
  const names = (at) => ["2026-12-31", "2027-01-01", "2027-01-02"].map((date) => dayName(date, businessDate(Date.parse(at))));
  assert.deepEqual(names("2026-12-31T23:30:00Z"), ["Today", "Tomorrow", null]);
  assert.deepEqual(names("2027-01-01T00:30:00Z"), ["Today", "Tomorrow", null], "last night's late showings are still today's");
  assert.deepEqual(names("2027-01-01T06:00:00Z"), [null, "Today", "Tomorrow"]);
  // The 25-hour day: 24 hours after midnight is still Sunday.
  assert.equal(dayName("2026-10-26", businessDate(Date.parse("2026-10-25T06:30:00Z"))), "Tomorrow");
});

test("a search nothing here matches is still searching until the wider one has answered", () => {
  const stage = (o) => searchStage({ query: "oppenheimer", local: 0, request: null, discovery: true, ...o });
  assert.equal(stage(), "searching", "waiting for typing to pause");
  assert.equal(stage({ request: { loading: true } }), "searching");
  assert.equal(stage({ request: { films: [] } }), "done");
  assert.equal(stage({ request: { films: [], error: "HTTP 502" } }), "failed");
  assert.equal(stage({ query: " o " }), "offer", "one letter isn't searched for by itself");
  assert.equal(stage({ local: 2 }), "offer", "nor is a title found here");
  assert.equal(stage({ local: 2, request: { loading: true } }), "searching");
  assert.equal(stage({ discovery: false }), "off");
});

test("routes ignore what they can't use", () => {
  assert.deepEqual(parseRoute("#nowhere/2027-13"), { page: "films", period: null, q: "", film: null });
  assert.deepEqual(parseRoute("#settings?q=x"), { page: "settings", period: null, q: "", film: null });
  assert.equal(parseRoute("#film/%E0%A4%A").film, null);
  assert.equal(parseRoute("#films/upcoming/film/").film, null);
  assert.deepEqual(parseRoute("#favourites?show=nothing&day=2027-01-09&sort=popular"), { page: "favourites", period: null, q: "", film: null });
  assert.deepEqual(parseRoute("#films/now?sort=x&cinemas=,<b>&day=soon"), { page: "films", period: "now", q: "", film: null });
});

test("routes round-trip through the hash", () => {
  const routes = [
    { page: "films", period: "now", q: "", film: null },
    { page: "films", period: "rereleases", q: "", film: null },
    { page: "films", period: null, q: "a & b?", film: null },
    { page: "films", period: "upcoming", q: "", film: "the key: part 2" },
    { page: "favourites", period: null, q: "", film: "x/y" },
    { page: "settings", period: null, q: "", film: null },
    { page: "imax", period: null, q: "", film: null },
    { page: "imax", period: null, q: "", film: "tmdb:42" },
    { page: "cinemas", period: null, q: "", film: null, cinema: null },
    { page: "cinemas", period: null, q: "", film: null, cinema: "grand-chain" },
    { page: "cinemas", period: null, q: "", film: "x/y", cinema: "grand-chain" },
    { page: "cinemas", period: null, q: "", film: null, cinema: "grand-chain", day: "2027-01-09" },
    { page: "films", period: "now", q: "", film: null, popular: true, cinemas: ["odeon", "grand-chain"] },
    { page: "films", period: "now", q: "", film: "x/y", day: "2027-01-09", popular: true },
    { page: "favourites", period: null, q: "", film: null, show: "sale" },
  ];
  for (const route of routes) assert.deepEqual(parseRoute(formatRoute(route)), route);
  assert.equal(formatRoute({ page: "films" }), "");
  assert.equal(formatRoute({ page: "films", period: "upcoming", q: "dune" }), "#films?q=dune");
  assert.equal(formatRoute({ page: "films", period: "now", popular: true, cinemas: ["odeon", "road"] }), "#films/now?sort=popular&cinemas=odeon,road");
  assert.equal(formatRoute({ page: "settings", popular: true, cinemas: ["odeon"], show: "sale", day: "2027-01-09" }), "#settings", "each filter only where it applies");
});

test("a last showing needs a near date and later listings for other films", () => {
  const film = { status: "bookable", lastDate: "2026-12-22" };
  assert.equal(lastShowing(film, "2026-12-22", "2026-12-31"), "2026-12-22", "today");
  assert.equal(lastShowing(film, "2026-12-21", "2026-12-31"), "2026-12-22", "tomorrow");
  assert.equal(lastShowing(film, "2026-12-20", "2026-12-31"), null, "later than tomorrow");
  assert.equal(lastShowing(film, "2026-12-21", "2026-12-22"), null, "the cinema lists nothing later yet");
  assert.equal(lastShowing(film, "2026-12-23", "2026-12-31"), null, "already past");
  assert.equal(lastShowing({ ...film, status: "upcoming" }, "2026-12-21", "2026-12-31"), null);
  assert.equal(lastShowing({ status: "bookable", lastDate: "2027-01-01" }, "2026-12-31", "2027-01-05"), "2027-01-01");
});

test("titles in capitals become title case, and joining words are lowered in the middle", () => {
  const cases = {
    "THE SNOWMAN AND THE SNOWDOG": "The Snowman and the Snowdog",
    "MISSION: THE RETURN": "Mission: The Return",
    "ZERO A.D.": "Zero A.D.",
    "BTS LIVE II": "BTS Live II",
    "Bonnie And Clyde": "Bonnie and Clyde",
    "Harry Potter And The Philosopher's Stone": "Harry Potter and the Philosopher's Stone",
    "Dune: The Beginning": "Dune: The Beginning",
    "The Cat in the Hat": "The Cat in the Hat",
    "Stand By Me": "Stand By Me",
    "Judge Of The": "Judge of The",
    "A Director's The Film": "A Director's The Film",
    "1917": "1917",
  };
  for (const [title, shown] of Object.entries(cases)) assert.equal(displayTitle(title), shown);
});

test("next showings skip started ones and move to the next listed day", () => {
  const at = (date, time) => ({ id: date + time, startsAt: `${date}T${time}:00+00:00` });
  const days = [
    { date: "2026-12-20", showtimes: [at("2026-12-20", "21:00"), at("2026-12-20", "12:00")] },
    { date: "2026-12-21", showtimes: [at("2026-12-21", "18:00"), at("2026-12-21", "13:00"), at("2026-12-21", "20:00"), at("2026-12-21", "22:00")] },
  ];
  const evening = Date.parse("2026-12-20T18:00:00Z");
  assert.deepEqual(nextShowings(days, evening).showings.map((s) => s.id), ["2026-12-2021:00"]);
  const late = nextShowings(days, Date.parse("2026-12-20T21:30:00Z"));
  assert.equal(late.date, "2026-12-21");
  assert.deepEqual(late.showings.map((s) => s.id), ["2026-12-2113:00", "2026-12-2118:00", "2026-12-2120:00"]);
  assert.equal(late.more, 1);
  assert.equal(nextShowings(days, Date.parse("2026-12-22T00:00:00Z")), null);
  assert.equal(nextShowings(undefined), null);
});

test("posters are asked for at the size the screen needs", () => {
  const f = { poster: "https://odeon.example/P/1?width=300", tmdbPoster: "/a.jpg" };
  assert.deepEqual(posterUrls(f, 200, 1), { odeon: "https://odeon.example/P/1?width=300", tmdb: "https://image.tmdb.org/t/p/w342/a.jpg", own: null });
  assert.deepEqual(posterUrls(f, 200, 2), { odeon: "https://odeon.example/P/1?width=500", tmdb: "https://image.tmdb.org/t/p/w500/a.jpg", own: null });
  assert.deepEqual(posterUrls(f, 300, 4), { odeon: "https://odeon.example/P/1?width=1000", tmdb: "https://image.tmdb.org/t/p/w780/a.jpg", own: null });
  assert.deepEqual(posterUrls({ art: "/art/1" }, 200, 1), { odeon: null, tmdb: null, own: "/art/1" });
});

test("choosing cinemas narrows a film to where and when it is on there", () => {
  const f = { title: "Film", status: "bookable", releaseDate: "2027-01-01", firstDate: "2027-01-01", lastDate: "2027-02-01",
    at: { odeon: ["2027-01-10", "2027-01-20"], road: ["2027-01-01", "2027-02-01"] } };
  assert.equal(atCinemas(f, null), f);
  const here = atCinemas(f, new Set(["odeon"]));
  assert.deepEqual([here.firstDate, here.lastDate, Object.keys(here.at)], ["2027-01-10", "2027-01-20", ["odeon"]]);
  assert.equal(atCinemas(f, new Set(["picture"])), null);
  // ODEON's catalogue lists films before their times; other cinemas' don't.
  const coming = { ...f, at: { road: f.at.road } };
  assert.equal(atCinemas(coming, new Set(["odeon"])).status, "upcoming");
  assert.equal(atCinemas({ ...coming, elsewhere: true }, new Set(["odeon"])), null);
  assert.equal(atCinemas({ title: "Dated", status: "following", ukDate: "2027-03-01" }, new Set(["odeon"])), null);
});

test("a film is filed under its first showing, else its UK date", () => {
  assert.equal(dueDate({ status: "bookable", releaseDate: "2027-02-05T00:00:00", firstDate: "2027-01-28" }), "2027-01-28");
  assert.equal(dueDate({ status: "upcoming", releaseDate: "2027-02-05T00:00:00", firstDate: null }), "2027-02-05");
  assert.equal(dueDate({ status: "following", ukDate: "2027-03-01", distribution: { date: "2027-03-02" } }), "2027-03-02");
  assert.equal(dueDate({ status: "following" }), null);
});

test("favourites fill one row, as many as fit", () => {
  const wide = 80; // a 1360px page, in rem
  assert.deepEqual(favouriteGrid(4, wide), { columns: 4, shown: 4 });
  assert.deepEqual(favouriteGrid(5, wide), { columns: 5, shown: 5 });
  assert.deepEqual(favouriteGrid(6, wide), { columns: 5, shown: 5 });
  assert.equal(favouriteGrid(1, wide).columns, 3, "one card doesn't stretch across the page");
  assert.deepEqual(favouriteGrid(7, 48), { columns: 3, shown: 3 });
  assert.deepEqual(favouriteGrid(3, 10), { columns: 1, shown: 1 });
});
