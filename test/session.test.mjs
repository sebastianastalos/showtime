import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startServer } from "../src/server.mjs";
import { createSessions } from "../src/session.mjs";
import { writeJson } from "../src/store.mjs";

const PASSWORD = "correct horse battery";
const from = (cookie, headers = {}) => /** @type {any} */ ({ headers: { ...headers, ...(cookie && { cookie: cookie.split(";")[0] }) } });

test("only a cookie this password signed, and still in date, is the owner's", async () => {
  let now = 1_000_000;
  const sessions = createSessions(PASSWORD, () => now);
  assert.equal(await sessions.signIn(from(), "wrong"), null);
  const { cookie } = await sessions.signIn(from(), PASSWORD);
  assert.match(cookie, /; HttpOnly; SameSite=Strict$/);
  assert.equal(sessions.isOwner(from(cookie)), true);
  assert.equal(sessions.isOwner(from()), false);
  assert.equal(sessions.isOwner(from(cookie.replace(/=(\d)/, "=9$1"))), false, "a later expiry isn't signed");
  assert.equal(sessions.isOwner(from("showtime_owner=1.x")), false);
  assert.equal(createSessions("another password", () => now).isOwner(from(cookie)), false, "a new password signs out");
  now += 366 * 864e5;
  assert.equal(sessions.isOwner(from(cookie)), false);
  assert.match((await sessions.signIn(from(null, { "x-forwarded-proto": "https" }), PASSWORD)).cookie, /; Secure$/);
  assert.equal(createSessions("").isOwner(from()), true, "no password, no login");
});

test("ten wrong passwords pause sign-in for everyone, even all at once", async () => {
  let now = 0;
  const sessions = createSessions(PASSWORD, () => now);
  const results = await Promise.all(Array.from({ length: 14 }, () => sessions.signIn(from(), "guess")));
  assert.equal(results.filter((r) => r === null).length, 10);
  assert.deepEqual(await sessions.signIn(from(), PASSWORD), { wait: 15 * 60_000 });
  now += 15 * 60_000;
  assert.ok((await sessions.signIn(from(), PASSWORD)).cookie);
  assert.equal(await sessions.signIn(from(), "guess"), null, "signing in clears the count");
});

async function serve(t, password) {
  const dir = await mkdtemp(join(tmpdir(), "showtime-session-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const settingsFile = join(dir, "settings.json");
  await writeJson(settingsFile, {
    watch: ["alpha", "old"], marks: { alpha: { state: "booked", at: "2099-01-01" } }, alertAll: true, ukAlerts: false, showIndian: false,
    following: [{ key: "tmdb:9", tmdbId: 9, title: "Secret Pick" }],
  });
  const film = (key, releaseDate) => ({ key, title: key, releaseDate, url: `https://example.invalid/${key}` });
  const snapshot = {
    cinema: "ODEON Example", checkedAt: "2099-01-01T12:00:00.000Z", siteIds: ["1"], dates: new Map(), filmIds: new Map(),
    films: [film("alpha", "2099-03-01"), film("beta", "2099-02-01"), film("old", "2000-01-01")],
    deliveryError: { message: "Alerts for alpha failed", setAside: ["alpha"] },
  };
  let alerts = 0;
  const server = startServer({
    port: 0, settingsFile, status: () => ({ snapshot, lastError: "token for site 1 refused", nextCheckAt: null }), log: () => {},
    showtimes: async () => ({ days: [] }), seats: async () => ({}), testAlert: async () => { alerts++; }, sessions: createSessions(password),
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  const get = async (cookie = "") => (await fetch(`${base}/api/films`, { headers: { cookie } })).json();
  const post = (path, body, cookie = "") => fetch(base + path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", cookie } });
  return { get, post, settings: () => readFile(settingsFile, "utf8"), alerts: () => alerts };
}

test("a guest sees the listings and nothing of the owner's", async (t) => {
  const { get } = await serve(t, PASSWORD);
  const body = await get();
  assert.deepEqual([body.owner, body.login, body.showIndian], [false, true, false]);
  assert.deepEqual(body.films.map((f) => [f.key, f.watched, f.mark]), [["beta", false, null], ["alpha", false, null]], "a film kept only by the owner's star isn't listed");
  assert.deepEqual([body.following, body.marks, body.deliveryError, body.alertAll, body.ukAlerts], [[], {}, null, undefined, undefined]);
  assert.doesNotMatch(JSON.stringify(body), /Secret Pick|booked|token for site/);
});

test("a guest can't change anything or send an alert", async (t) => {
  const { post, settings, alerts } = await serve(t, PASSWORD);
  const before = await settings();
  const tries = [["/api/watch", { key: "beta", watched: true }], ["/api/mark", { key: "beta", state: "booked" }], ["/api/settings", { alertAll: false }], ["/api/test-alert", {}]];
  for (const [path, body] of tries) {
    for (const cookie of ["", "showtime_owner=9999999999999.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"]) assert.equal((await post(path, body, cookie)).status, 401, path);
  }
  assert.equal(await settings(), before);
  assert.equal(alerts(), 0);
});

test("the owner signs in, changes things and signs out", async (t) => {
  const { get, post, settings } = await serve(t, PASSWORD);
  assert.equal((await post("/api/login", { password: "nope" })).status, 401);
  assert.equal((await post("/api/login", {})).status, 400);
  const signedIn = await post("/api/login", { password: PASSWORD });
  const cookie = signedIn.headers.get("set-cookie").split(";")[0];
  const body = await get(cookie);
  assert.deepEqual([body.owner, body.alertAll, body.following.length, body.lastError], [true, true, 1, "token for site 1 refused"]);
  assert.deepEqual(body.films.filter((f) => f.watched).map((f) => f.key), ["old", "alpha"]);
  assert.equal((await post("/api/watch", { key: "beta", watched: true }, cookie)).status, 200);
  assert.deepEqual(JSON.parse(await settings()).watch, ["alpha", "beta", "old"]);
  assert.match((await post("/api/logout", {}, cookie)).headers.get("set-cookie"), /^showtime_owner=; Path=\/; Max-Age=0/);
});

test("without a password there's no login, and it all works as before", async (t) => {
  const { get, post } = await serve(t, undefined);
  const body = await get();
  assert.deepEqual([body.owner, body.login, body.alertAll], [true, false, true]);
  assert.equal((await post("/api/watch", { key: "beta", watched: true })).status, 200);
  assert.equal((await post("/api/login", { password: "x" })).status, 404);
});
