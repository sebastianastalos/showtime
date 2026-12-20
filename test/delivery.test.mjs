import assert from "node:assert/strict";
import test from "node:test";
import { harness } from "./support/harness.mjs";

const D = (n) => `2099-03-${String(n).padStart(2, "0")}`;
const mentions = (body, title) => JSON.stringify(body).includes(title);

// Established cinema: "Other" is the baseline, then the given films go on sale.
async function onSale(t, titles, { webhookStatus, ...options } = {}) {
  const films = [{ id: "0", title: "Other" }, ...titles.map((title, i) => ({ id: String(i + 1), title }))];
  let live = false; // the baseline's welcome message always gets through
  const status = (body) => (live && webhookStatus ? webhookStatus(body) : 200);
  const h = await harness(t, { films, screenings: new Map([["0", [D(1)]]]), webhookStatus: status, ...options });
  await h.run();
  live = true;
  h.clear();
  titles.forEach((_, i) => h.screenings.set(String(i + 1), [D(2 + i)]));
  return h;
}

test("a message rejected outright is set aside and doesn't block later alerts", async (t) => {
  const h = await onSale(t, ["Alpha"], { webhookStatus: (body) => (mentions(body, "Alpha") ? 400 : 200) });
  const first = await h.run();
  assert.deepEqual(first.alerts.map((a) => a.title), ["Alpha"]);
  // The embed, then plain text; one film, so nothing smaller to try.
  assert.equal(h.posts.length, 2);
  assert.equal(h.posts[1].embeds, undefined);
  let state = await h.state();
  assert.deepEqual(state.pendingAlerts, []);
  assert.deepEqual(state.setAside.map((a) => [a.title, a.reason]), [["Alpha", "Webhook returned HTTP 400: rejected"]]);
  assert.equal(first.snapshot.deliveryError.status, 400);
  assert.deepEqual(first.snapshot.deliveryError.setAside, ["Alpha"]);
  assert.equal(first.snapshot.deliveryError.resolvedAt, null);

  // Alpha isn't retried, and the next film goes straight through.
  h.clear();
  h.films.push({ id: "9", title: "Beta" });
  h.screenings.set("9", [D(9)]);
  const second = await h.run();
  assert.deepEqual(h.titles(), ["Beta"]);
  assert.ok(second.snapshot.deliveryError.resolvedAt);
  state = await h.state();
  assert.deepEqual(state.pendingAlerts, []);
});

test("a rejected message is retried without posters before anything plainer", async (t) => {
  const h = await onSale(t, ["Alpha"], { posters: true, webhookStatus: (body) => (body.attachments?.length ? 413 : 200) });
  await h.run();
  assert.deepEqual(h.posts.map((p) => [p.form, Boolean(p.embeds?.length)]), [[true, true], [false, true]]);
  assert.equal(h.posts[1].embeds[0].thumbnail, undefined);
  assert.deepEqual((await h.state()).setAside, []);
});

test("a rejected batch falls back to plain text, then one film per message", async (t) => {
  // Embeds are refused, and so is any message naming Alpha.
  const h = await onSale(t, ["Alpha", "Beta", "Gamma"], { webhookStatus: (body) => (body.embeds?.length || mentions(body, "Alpha") ? 400 : 200) });
  await h.run();
  const texts = h.posts.map((p) => p.content);
  assert.match(texts[1], /Alpha[\s\S]*Beta[\s\S]*Gamma/); // the whole batch as text
  assert.deepEqual(texts.slice(2).map((text) => text.match(/\*\*(\w+)\*\*/)[1]), ["Alpha", "Beta", "Gamma"]);
  const state = await h.state();
  assert.deepEqual(state.setAside.map((a) => a.title), ["Alpha"]);
  assert.deepEqual(state.pendingAlerts, []);
});

test("a temporary failure keeps alerts pending but still returns the page's data", async (t) => {
  const h = await onSale(t, ["Alpha"], { webhookStatus: () => 503 });
  const err = await h.run().then(() => null, (e) => e);
  assert.match(err.message, /HTTP 503/);
  assert.equal(h.posts.length, 1); // no fallbacks for a server error
  assert.deepEqual(err.snapshot.dates.get("alpha"), [D(2)]);
  assert.equal(err.snapshot.deliveryError.status, 503);
  assert.deepEqual((await h.state()).pendingAlerts.map((a) => a.title), ["Alpha"]);
});

test("an unusable webhook keeps alerts pending instead of setting them aside", async (t) => {
  const h = await onSale(t, ["Alpha", "Beta"], { webhookStatus: () => 404 });
  await assert.rejects(h.run(), /HTTP 404/);
  assert.equal(h.posts.length, 1);
  const state = await h.state();
  assert.deepEqual(state.pendingAlerts.map((a) => a.title), ["Alpha", "Beta"]);
  assert.deepEqual(state.setAside, []);
  assert.equal(state.deliveryError.status, 404);
});

test("a rejected welcome message is skipped once", async (t) => {
  const h = await harness(t, {
    films: [{ id: "1", title: "Alpha" }], screenings: new Map([["1", [D(1)]]]),
    webhookStatus: (body) => (/now watching/.test(body.content) ? 400 : 200),
  });
  await h.run();
  await h.run();
  assert.equal(h.posts.length, 1);
  assert.equal((await h.state()).deliveryError.what, "welcome");
});

test("a test alert rejected in every form fails instead of being set aside", async (t) => {
  const { sendAlerts } = await import("../src/notify.mjs");
  const posts = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options?.method !== "POST") return new Response(null, { status: 404 });
    posts.push(JSON.parse(options.body));
    return new Response("rejected", { status: 400 });
  });
  const alert = { test: true, title: "Alpha", cinema: "ODEON Example", url: "https://example.invalid/alpha", dates: [D(1)], siteIds: ["1"] };
  await assert.rejects(sendAlerts("https://discord.invalid/api/webhooks/test", [alert], undefined, (a, err) => { throw err; }), /HTTP 400/);
  assert.match(posts[1].content, /^🔔 Test from Showtime: /);
});
