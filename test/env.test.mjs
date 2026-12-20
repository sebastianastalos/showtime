import assert from "node:assert/strict";
import test from "node:test";
import { intEnv, listEnv } from "../src/env.mjs";

test("integer settings fall back when unset and refuse anything that isn't a whole number in range", () => {
  const read = (value, range) => intEnv("CHECK_EVERY_MINUTES", 5, range, { CHECK_EVERY_MINUTES: value });
  assert.equal(read(undefined), 5);
  assert.equal(read(""), 5);
  assert.equal(read("  "), 5);
  assert.equal(read("10"), 10);
  assert.equal(read(" 7 "), 7);
  assert.equal(read("0", { min: 0 }), 0);
  assert.equal(read("65535", { min: 0, max: 65535 }), 65535);
  for (const bad of ["5m", "1.5", "NaN", "Infinity", "0x10", "1e3", "five", "-"]) {
    assert.throws(() => read(bad), /CHECK_EVERY_MINUTES must be a whole number/, bad);
  }
  assert.throws(() => read("0", { min: 1 }), /must be at least 1, not 0/);
  assert.throws(() => read("-3", { min: 0 }), /at least 0/);
  assert.throws(() => read("70000", { min: 0, max: 65535 }), /between 0 and 65535/);
  assert.throws(() => read("9", { max: 8 }), /at most 8/);
});

test("list settings are trimmed and skip empty entries", () => {
  assert.deepEqual(listEnv("X", {}), []);
  assert.deepEqual(listEnv("X", { X: " a.example , ,b.example:8443," }), ["a.example", "b.example:8443"]);
});
