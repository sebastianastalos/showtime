import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startServer } from "../src/server.mjs";
import { clientAddress, createSessions } from "../src/session.mjs";
import { writeJson } from "../src/store.mjs";

const PASSWORD = "correct horse battery";
const from = (cookie, headers = {}) => /** @type {any} */ ({ headers: { ...headers, ...(cookie && { cookie: cookie.split(";")[0] }) } });
/** A request from an address, carrying these Set-Cookie values back. */
const at = (remoteAddress, cookies = [], headers = {}) => /** @type {any} */ ({ socket: { remoteAddress }, headers: { ...headers, cookie: cookies.map((c) => c.split(";")[0]).join("; ") } });
const guesses = async (sessions, req, n = 10) => { for (let i = 0; i < n; i++) await sessions.signIn(req, "guess"); };

test("only a cookie this password signed, and still in date, is the owner's", async () => {
  let now = 1_000_000;
  const sessions = createSessions(PASSWORD, () => now);
  assert.equal(await sessions.signIn(from(), "wrong"), null);
  const { cookies: [cookie, device] } = await sessions.signIn(from(), PASSWORD);
  assert.match(cookie, /; HttpOnly; SameSite=Strict$/);
  assert.equal(sessions.isOwner(from(cookie)), true);
  assert.equal(sessions.isOwner(from()), false);
  assert.equal(sessions.isOwner(from(device)), false, "a known device isn't signed in");
  assert.equal(sessions.isOwner(from(device.replace("showtime_device", "showtime_owner"))), false);
  assert.equal(sessions.isOwner(from(cookie.replace(/=(\d)/, "=9$1"))), false, "a later expiry isn't signed");
  assert.equal(sessions.isOwner(from("showtime_owner=1.x")), false);
  assert.equal(createSessions("another password", () => now).isOwner(from(cookie)), false, "a new password signs out");
  now += 366 * 864e5;
  assert.equal(sessions.isOwner(from(cookie)), false);
  assert.match((await sessions.signIn(from(null, { "x-forwarded-proto": "https" }), PASSWORD)).cookies[0], /; Secure$/);
  assert.equal(createSessions("").isOwner(from()), true, "no password, no login");
});

test("ten wrong passwords pause sign-in for whoever made them, even all at once", async () => {
  let now = 0;
  const sessions = createSessions(PASSWORD, () => now);
  const results = await Promise.all(Array.from({ length: 14 }, () => sessions.signIn(from(), "guess")));
  assert.equal(results.filter((r) => r === null).length, 10);
  assert.deepEqual(await sessions.signIn(from(), PASSWORD), { wait: 15 * 60_000 });
  now += 15 * 60_000;
  assert.ok((await sessions.signIn(from(), PASSWORD)).cookies);
  assert.equal(await sessions.signIn(from(), "guess"), null, "signing in clears the count");
});

test("one address's wrong passwords don't pause another's", async () => {
  const sessions = createSessions(PASSWORD, () => 0);
  await guesses(sessions, at("192.0.2.1"));
  assert.ok((await sessions.signIn(at("192.0.2.1"), PASSWORD)).wait);
  assert.ok((await sessions.signIn(at("192.0.2.1", [], { "x-forwarded-for": "192.0.2.99" }), PASSWORD)).wait, "a made-up forwarded address is no way round");
  assert.ok((await sessions.signIn(at("192.0.2.2"), PASSWORD)).cookies);
  assert.ok((await sessions.signIn(at("192.0.2.1"), PASSWORD)).wait, "another's sign-in doesn't clear the count");
});

test("a device that has signed in before isn't locked out by others at its address", async () => {
  const sessions = createSessions(PASSWORD, () => 0);
  const proxy = "172.16.0.1"; // where everyone seems to come from
  const { cookies } = await sessions.signIn(at(proxy), PASSWORD);
  const out = sessions.signOut(at(proxy, cookies));
  assert.match(out[0], /^showtime_owner=; Path=\/; Max-Age=0/);
  assert.deepEqual(sessions.signOut(at(proxy)).length, 1, "a guest signing out isn't remembered");
  await guesses(sessions, at(proxy));
  assert.ok((await sessions.signIn(at(proxy), PASSWORD)).wait);
  assert.ok((await sessions.signIn(at(proxy, [out[1]]), PASSWORD)).cookies);
  // Its own count is limited too, and a cookie nobody signed gets none.
  await guesses(sessions, at(proxy, [out[1]]));
  assert.ok((await sessions.signIn(at(proxy, [out[1]]), PASSWORD)).wait);
  assert.ok((await sessions.signIn(at(proxy, [`showtime_device=${"A".repeat(22)}.${"A".repeat(43)}`]), PASSWORD)).wait);
  // A device signed in before this cookie existed gets one as it signs out.
  assert.match(sessions.signOut(at(proxy, [cookies[0]]))[1], /^showtime_device=/);
});

test("only so many clients are counted, the quietest forgotten first", async () => {
  const sessions = createSessions(PASSWORD, () => 0, 2);
  const wait = async (address) => Boolean((await sessions.signIn(at(address), "guess"))?.wait);
  await guesses(sessions, at("192.0.2.1"));
  await guesses(sessions, at("192.0.2.2"));
  assert.deepEqual([await wait("192.0.2.1"), await wait("192.0.2.2")], [true, true]);
  assert.equal(await wait("192.0.2.3"), false); // room is made by dropping .1
  assert.deepEqual([await wait("192.0.2.2"), await wait("192.0.2.1")], [true, false]);
});

test("an address is the same client however it's written", () => {
  const of = (remoteAddress) => clientAddress(at(remoteAddress));
  assert.equal(of("::ffff:192.0.2.1"), "192.0.2.1");
  assert.equal(of("2001:db8:0:1::5"), "2001:db8:0:1::/64");
  assert.equal(of("2001:db8:0:1:a:b:c:d"), "2001:db8:0:1::/64");
  assert.equal(of("fe80::1%eth0"), "fe80:0:0:0::/64");
  assert.equal(of("::1"), "0:0:0:0::/64");
  assert.equal(of(undefined), "unknown");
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
  const cookie = signedIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  assert.match(cookie, /^showtime_owner=[^;]+; showtime_device=/);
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
