import assert from "node:assert/strict";
import test from "node:test";
import { Odeon } from "../src/odeon.mjs";

// A JWT whose payload expires at `exp` (seconds); the signature is never checked here.
const jwt = (name, exp) => `x.${Buffer.from(JSON.stringify({ exp, name })).toString("base64url")}.y`;

function client({ valid = () => true } = {}) {
  let now = 1_000_000_000_000;
  const tokens = [];
  const scrapes = [];
  const requests = [];
  let gate = Promise.resolve();
  const odeon = new Odeon(null, {
    now: () => now,
    scrape: async () => {
      scrapes.push(now);
      await gate;
      const token = jwt(`t${scrapes.length}`, now / 1000 + 12 * 3600);
      tokens.push(token);
      return token;
    },
    fetch: async (url, { headers }) => {
      const token = headers.Authorization.slice("Bearer ".length);
      requests.push(token);
      return valid(token) ? Response.json({ ok: url.pathname }) : new Response(null, { status: 401 });
    },
  });
  return {
    odeon, tokens, scrapes, requests,
    advance: (ms) => { now += ms; },
    hold() { let open; gate = new Promise((r) => { open = r; }); return () => open(); },
  };
}

test("concurrent first requests share one token scrape", async () => {
  const c = client();
  const open = c.hold();
  const pending = Promise.all([c.odeon.get("sites"), c.odeon.get("films"), c.odeon.get("sites")]);
  open();
  await pending;
  assert.equal(c.scrapes.length, 1);
  assert.deepEqual(c.requests, [c.tokens[0], c.tokens[0], c.tokens[0]]);
});

test("a revoked token is replaced once for every request it failed", async () => {
  let revoked = null;
  const c = client({ valid: (token) => token !== revoked });
  await c.odeon.get("sites");
  revoked = c.tokens[0];
  c.advance(5 * 60_000);
  await Promise.all(Array.from({ length: 5 }, () => c.odeon.get("films")));
  assert.equal(c.scrapes.length, 2);
  assert.equal(c.requests.filter((t) => t === c.tokens[1]).length, 5);
});

test("a token refused again straight after a refresh is not scraped for a second time", async () => {
  const c = client({ valid: () => false });
  await assert.rejects(c.odeon.get("sites"), /refresh paused/);
  await assert.rejects(c.odeon.get("sites"), /refresh paused/);
  assert.equal(c.scrapes.length, 1);
});

test("failed scrapes back off exponentially and recover", async () => {
  const c = client();
  let fail = true;
  const scrape = c.odeon.scrape;
  c.odeon.scrape = async () => {
    if (fail) { c.scrapes.push("fail"); throw new Error("HTTP 403"); }
    return scrape();
  };
  await assert.rejects(c.odeon.get("sites"), /HTTP 403/);
  await assert.rejects(c.odeon.get("sites"), /paused for 30s after: HTTP 403/);
  c.advance(30_000);
  await assert.rejects(c.odeon.get("sites"), /HTTP 403/);
  c.advance(30_000);
  await assert.rejects(c.odeon.get("sites"), /paused for 30s/); // now 60 s
  c.advance(30_000);
  await assert.rejects(c.odeon.get("sites"), /HTTP 403/);
  assert.equal(c.scrapes.length, 3);
  for (let i = 0; i < 10; i++) {
    c.advance(60 * 60_000);
    await assert.rejects(c.odeon.get("sites"), /HTTP 403/);
  }
  await assert.rejects(c.odeon.get("sites"), /paused for 900s/); // capped at 15 minutes
  fail = false;
  c.advance(15 * 60_000);
  assert.deepEqual(await c.odeon.get("sites"), { ok: "/WSVistaWebClient/ocapi/v1/sites" });
});

test("a token is renewed shortly before it expires, and kept if renewing fails", async () => {
  const c = client();
  await c.odeon.get("sites");
  c.advance(12 * 3600_000 - 5 * 60_000); // inside the 10-minute margin
  c.odeon.scrape = async () => { c.scrapes.push("fail"); throw new Error("blocked"); };
  await c.odeon.get("sites");
  assert.deepEqual(c.requests, [c.tokens[0], c.tokens[0]]);
  assert.equal(c.scrapes.length, 2);
  c.advance(10 * 60_000); // now expired
  await assert.rejects(c.odeon.get("sites"), /blocked/);
});
