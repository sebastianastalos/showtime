import test from "node:test";
import assert from "node:assert/strict";
import { project } from "../src/ui/map.js";

test("a place lands where it belongs on the map", () => {
  const map = { box: [10, 20, 12, 24], size: [400, 200] };
  assert.deepEqual(project(map, [12, 20]), { x: 0, y: 0 });
  const corner = project(map, [10, 24]);
  assert.deepEqual([corner.x, Math.round(corner.y)], [400, 200]);
  const middle = project(map, [11, 22]);
  assert.equal(middle.x, 200);
  assert.ok(middle.y > 100 && middle.y < 101, "Mercator puts the middle latitude just below the centre");
});
