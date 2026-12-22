import assert from "node:assert/strict";
import test from "node:test";
import { asGuest, parseGuest, withMark, withStar } from "../src/ui/guest.js";

const none = parseGuest(null);
const film = (key, more) => ({ key, title: key, status: "upcoming", watched: false, ...more });
const body = (...films) => ({ owner: false, showEvents: false, showIndian: false, following: [], films });

test("a guest's stars and marks go onto the listings", () => {
  const alpha = film("alpha", { tmdbId: 5 });
  const saved = withMark(withStar(none, alpha, true), alpha, "booked");
  const { films, following } = asGuest(body(alpha, film("beta")), saved);
  assert.deepEqual(films.map((f) => [f.key, f.watched, f.mark?.state]), [["alpha", true, "booked"], ["beta", false, undefined]]);
  assert.deepEqual(following, []);
  const [renamed] = asGuest(body(film("alpha: anniversary", { tmdbId: 5 })), saved).films;
  assert.deepEqual([renamed.watched, renamed.mark.state], [true, "booked"], "the same film under another name");
});

test("a starred film no cinema lists is kept, with any date since learned", () => {
  const saved = withStar(none, film("tmdb:7", { tmdbId: 7, title: "Moon Saga", scores: null, synopsis: "" }), true);
  const { following } = asGuest(body(), saved, [{ tmdbId: 7, ukDate: "2099-01-01" }]);
  assert.deepEqual(following.map((f) => [f.key, f.title, f.status, f.watched, f.ukDate]), [["tmdb:7", "Moon Saga", "following", true, "2099-01-01"]]);
  assert.deepEqual(asGuest(body(), withStar(none, film("gone"), true)).following, [], "one with no TMDB id has nowhere to go");
});

test("unstarring and clearing take off what was saved under either name", () => {
  const listed = film("alpha", { tmdbId: 5 });
  const saved = withMark(withStar(none, listed, true), listed, "booked");
  const later = film("tmdb:5", { tmdbId: 5 });
  assert.deepEqual(withMark(withStar(saved, later, false), later, null), { stars: [], marks: {}, shows: {} });
  assert.equal(withStar(saved, listed, true).stars.length, 1);
});

test("listing choices start from the server's, and unreadable storage from nothing", () => {
  assert.equal(asGuest(body(), none).showIndian, false);
  assert.equal(asGuest(body(), { ...none, shows: { showIndian: true } }).showIndian, true);
  for (const text of ["{", "null", "[]", '{"stars":{},"marks":[]}', '{"stars":[null,{"key":1}],"shows":{"alertAll":true}}']) assert.deepEqual(parseGuest(text), none, text);
});
