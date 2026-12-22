import test from "node:test";
import assert from "node:assert/strict";
import { project, spread } from "../src/ui/map.js";

test("a place lands where it belongs on the map", () => {
  const map = { box: [10, 20, 12, 24], size: [400, 200] };
  assert.deepEqual(project(map, [12, 20]), { x: 0, y: 0 });
  const corner = project(map, [10, 24]);
  assert.deepEqual([corner.x, Math.round(corner.y)], [400, 200]);
  const middle = project(map, [11, 22]);
  assert.equal(middle.x, 200);
  assert.ok(middle.y > 100 && middle.y < 101, "Mercator puts the middle latitude just below the centre");
});

test("pins that would cover each other move just far enough apart", () => {
  const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const given = [{ x: 100, y: 100 }, { x: 104, y: 103 }, { x: 300, y: 100 }];
  const [a, b, c] = spread(given, 46);
  assert.ok(apart(a, b) >= 45, "the two neighbours clear each other");
  assert.ok(Math.abs((a.x + b.x) / 2 - 102) < 0.01 && Math.abs((a.y + b.y) / 2 - 101.5) < 0.01, "they share the move");
  assert.ok(a.x < b.x && a.y < b.y, "and keep their directions from each other");
  assert.deepEqual(c, given[2], "one with room stays exactly where it is");
  assert.deepEqual(given[0], { x: 100, y: 100 }, "the real places aren't changed");
});

test("a crowd of pins, or two in one spot, still spreads out", () => {
  const crowd = spread([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 20, y: 10 }, { x: 40, y: 0 }, { x: 25, y: 60 }], 46);
  for (let i = 0; i < crowd.length; i++) for (let j = i + 1; j < crowd.length; j++) {
    assert.ok(Math.hypot(crowd[i].x - crowd[j].x, crowd[i].y - crowd[j].y) >= 44, `${i} and ${j} are clear`);
  }
});
