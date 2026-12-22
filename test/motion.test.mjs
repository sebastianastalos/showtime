import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { flight } from "../src/ui/motion.js";

test("popcorn goes up, then falls past the star as it fades", () => {
  const frames = flight(-90, 300, 0.8, 90);
  const heights = frames.map((f) => Number(f.transform.match(/, (-?[\d.]+)px/)[1]));
  const top = heights.indexOf(Math.min(...heights));
  assert.ok(heights[top] < -40 && top > 0 && top < heights.length - 1);
  assert.ok(heights.at(-1) > 0);
  assert.deepEqual([frames[0].opacity, frames.at(-1).opacity], [1, 0]);
  assert.match(frames.at(-1).transform, /rotate\(90deg\) scale\(1\.00\)$/);
});

test("the server has every script the page imports", async () => {
  const [app, server] = await Promise.all(["src/ui/app.js", "src/server.mjs"].map((file) => readFile(new URL(`../${file}`, import.meta.url), "utf8")));
  const scripts = [...app.matchAll(/(?:from|import\() ?"\.?(\/[\w.-]+\.js)"/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 2 && scripts.includes("/motion.js"));
  for (const path of scripts) assert.ok(server.includes(`"${path}": [`), `${path} isn't served`);
});
