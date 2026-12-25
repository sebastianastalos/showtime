import test from "node:test";
import assert from "node:assert/strict";
import { programmeLookup, programmeMatch } from "../src/programme.mjs";

const original = { id: 1, title: "A Winter’s Tale", release_date: "1997-01-02", poster_path: "/original.jpg", vote_count: 1100 };
const remake = { ...original, id: 2, release_date: "2016-04-09", poster_path: "/new.jpg", vote_count: 500 };

test("only a unique year and title match offers a direct follow", () => {
  const hit = programmeMatch([remake, original], "A Winter's Tale", 1997);
  assert.equal(hit.tmdbId, original.id);
  assert.equal(hit.tmdbPoster, original.poster_path);
  assert.equal(hit.status, "following");
  assert.equal(programmeMatch([original, remake], original.title, null), null);
  assert.equal(programmeMatch([original, remake], original.title, 1982), null);
  assert.equal(programmeMatch([{ ...original, adult: true }], original.title, 1997), null);
});

test("a famous film is followed despite an unknown namesake, a year one out or an added subtitle", () => {
  const unknown = { ...original, id: 3, vote_count: 0 };
  const id = (...args) => programmeMatch(...args)?.tmdbId;
  assert.equal(id([unknown, original], original.title, 1997), original.id);
  assert.equal(id([original], original.title, 1998), original.id);
  const alias = programmeMatch([original], original.title + ": A Journey", 1997);
  assert.deepEqual([alias.tmdbId, alias.title, alias.originalYear], [original.id, original.title + ": A Journey", 1997]);
  assert.equal(id([original, { ...unknown, vote_count: 900 }], original.title, 1997), undefined, "two known ones are too close to call");
  assert.equal(id([original], original.title, 1999), undefined);
  assert.equal(id([original], original.title, null), undefined, "a title alone never will");
});

test("ambiguous, alternate and undated titles may supply art but never a follow ID", () => {
  const original = { id: 1, title: "A Winter’s Tale", release_date: "1997-01-02", poster_path: "/original.jpg", vote_count: 400 };
  const art = { tmdbPoster: original.poster_path };
  assert.deepEqual(programmeMatch([original], original.title, 1998), art);
  assert.deepEqual(programmeMatch([original], original.title + ": A Journey", 1997), art);
  assert.deepEqual(programmeMatch([original], original.title, null), art);
  assert.deepEqual(programmeMatch([original, { ...original, id: 3, vote_count: 1 }], original.title, 1997), art);
  assert.equal(programmeMatch([{ ...original, poster_path: null }], original.title, null), null);
});

test("lookups coalesce, cache misses, retry failures and cap concurrent searches", async () => {
  let calls = 0, active = 0, peak = 0;
  const lookup = programmeLookup({ get: async () => {
    if (++calls === 1) throw new Error("unavailable");
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return { results: [original] };
  } });
  await assert.rejects(lookup(original.title, 1997), /unavailable/);
  const a = lookup(original.title, 1997);
  assert.equal(lookup(original.title, 1997), a);
  await Promise.all([a, ...Array.from({ length: 8 }, (_, i) => lookup("Unknown " + i, null))]);
  assert.equal(await lookup("Unknown 1", null), null);
  assert.equal(calls, 10);
  assert.equal(peak, 3);
});
