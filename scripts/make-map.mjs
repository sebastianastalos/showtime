#!/usr/bin/env node
/**
 * Builds a small vector basemap for one area from OpenStreetMap, as one JSON file.
 *
 *   node scripts/make-map.mjs <south,west,north,east> <out.json> [--cache <dir>]
 *
 * The box is the only thing that says where the map is, so this script names no place. Keep
 * the box and the output (map.json, beside cinemas.json) private. Two Overpass requests are made, one after the other; with
 * --cache the raw answers are kept, so tuning the output doesn't ask the server again.
 *
 * Each layer is a single SVG path string in integer units of UNIT metres, ready for
 * `new Path2D(d)` or `<path d>`. Data © OpenStreetMap contributors, ODbL 1.0.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const ENDPOINT = process.env.OVERPASS_URL ?? "https://overpass-api.de/api/interpreter";
const AGENT = "local-map-generator/1.0";
const UNIT = 5; // metres per unit
const CELL = 60; // metres per cell when merging built-up areas into one shape
const HECTARE = 10_000;

const QUERIES = {
  lines: `(way[highway~"^(motorway|trunk|primary|secondary)$"];way[railway=rail][!service];
    way[waterway~"^(river|canal)$"];node[place~"^(city|town|suburb|village)$"];);`,
  areas: `(wr[natural~"^(water|wood)$"];wr[leisure~"^(park|nature_reserve|golf_course)$"];
    wr[landuse~"^(residential|industrial|commercial|retail|forest)$"];);`,
};

// ---------- reading ----------

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function overpass(name, box, cache) {
  const file = cache && join(cache, `${name}.json`);
  if (file) try { return JSON.parse(await readFile(file, "utf8")).elements; } catch { /* not fetched yet */ }
  const data = `[out:json][timeout:170][maxsize:536870912][bbox:${box}];${QUERIES[name]}out tags geom qt;`;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(ENDPOINT, { method: "POST", headers: { "User-Agent": AGENT }, body: new URLSearchParams({ data }) });
    const text = await res.text();
    if (res.ok) {
      const { elements, remark } = JSON.parse(text);
      if (remark) throw new Error(`Overpass gave up on "${name}": ${remark}`);
      if (file) { await mkdir(cache, { recursive: true }); await writeFile(file, text); }
      return elements;
    }
    if (![429, 502, 503, 504].includes(res.status) || attempt === 2) throw new Error(`Overpass answered ${res.status} for "${name}"`);
    const pause = Math.max(Number(res.headers.get("retry-after")) || 0, 60 * 4 ** attempt);
    console.error(`${name}: ${res.status}, trying again in ${pause}s`);
    await wait(pause * 1000);
  }
}

// ---------- geometry (points are [x, y] in metres from the top left corner) ----------

function projector([south, west, north, east]) {
  const R = 6378137, rad = Math.PI / 180;
  const k = Math.cos(((south + north) / 2) * rad); // so that a metre on the map is a metre on the ground
  const my = (lat) => R * Math.log(Math.tan(Math.PI / 4 + (lat * rad) / 2));
  const project = ({ lat, lon }) => [(lon - west) * rad * R * k, (my(north) - my(lat)) * k];
  return { project, size: project({ lat: south, lon: east }) };
}

/** Douglas-Peucker, without recursion. */
function simplify(points, tolerance) {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a], dx = points[b][0] - ax, dy = points[b][1] - ay, len = dx * dx + dy * dy;
    let worst = tolerance * tolerance, at = 0;
    for (let i = a + 1; i < b; i++) {
      const px = points[i][0] - ax, py = points[i][1] - ay;
      const t = len ? Math.max(0, Math.min(1, (px * dx + py * dy) / len)) : 0;
      const d = (px - t * dx) ** 2 + (py - t * dy) ** 2;
      if (d > worst) { worst = d; at = i; }
    }
    if (at) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return points.filter((_, i) => keep[i]);
}

const same = (a, b) => a[0] === b[0] && a[1] === b[1];
const area = (ring) => ring.reduce((sum, [x, y], i) => { const [u, v] = ring[(i + 1) % ring.length]; return sum + x * v - u * y; }, 0) / 2;

/** Joins lines that share an end, so long roads simplify as one line and rings close. */
function join_(lines) {
  const ends = new Map(), key = (p) => `${p[0]},${p[1]}`, left = new Set(lines);
  for (const l of lines) for (const p of [l[0], l.at(-1)]) ends.set(key(p), [...(ends.get(key(p)) ?? []), l]);
  const out = [];
  for (const line of lines) {
    if (!left.delete(line)) continue;
    let run = line;
    for (let side = 0; side < 2; side++) {
      for (;;) {
        const tip = run.at(-1);
        if (same(tip, run[0])) break;
        const next = ends.get(key(tip)).find((l) => left.has(l));
        if (!next) break;
        left.delete(next);
        run = run.concat((same(next[0], tip) ? next : next.toReversed()).slice(1));
      }
      run = run.toReversed();
    }
    out.push(run);
  }
  return out;
}

/** The parts of a line inside the box, with one point of overhang so it reaches the edge. */
function clipLine(line, [w, h]) {
  const inside = ([x, y]) => x >= 0 && y >= 0 && x <= w && y <= h;
  const parts = [];
  let part = null;
  for (let i = 1; i < line.length; i++) {
    if (inside(line[i - 1]) || inside(line[i])) (part ??= [line[i - 1]]).push(line[i]);
    else if (part) { parts.push(part); part = null; }
  }
  if (part) parts.push(part);
  return parts;
}

/** Sutherland-Hodgman against the box. */
function clipRing(ring, [w, h]) {
  for (const [axis, limit, sign] of [[0, 0, 1], [0, w, -1], [1, 0, 1], [1, h, -1]]) {
    const out = [];
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length], a = (p[axis] - limit) * sign, b = (q[axis] - limit) * sign;
      if (a >= 0) out.push(p);
      if (a >= 0 !== b >= 0) { const t = a / (a - b); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    });
    ring = out;
    if (!ring.length) break;
  }
  return ring;
}

/** An element's rings: outer ones clockwise and holes the other way, for a non-zero fill. */
function rings(element, project) {
  const line = (g) => g.filter(Boolean).map(project);
  if (element.type === "way") return element.geometry?.length > 3 ? [orient(line(element.geometry), 1)] : [];
  const role = (inner) => (element.members ?? []).filter((m) => m.type === "way" && m.geometry && (m.role === "inner") === inner).map((m) => line(m.geometry));
  const closed = (lines) => join_(lines.filter((l) => l.length > 1)).filter((r) => r.length > 3 && same(r[0], r.at(-1)));
  return [...closed(role(false)).map((r) => orient(r, 1)), ...closed(role(true)).map((r) => orient(r, -1))];
}
const orient = (ring, sign) => (Math.sign(area(ring)) === sign ? ring : ring.toReversed());

/**
 * Thousands of housing estates and industrial parks as a few soft shapes: painted onto a
 * grid, blurred to close the gaps between them, then traced round the half-way line.
 */
function merge(polygons, [w, h]) {
  const cols = Math.ceil(w / CELL) + 3, rows = Math.ceil(h / CELL) + 3;
  let grid = new Float32Array(cols * rows);
  for (const shape of polygons) {
    for (let row = 1; row < rows - 1; row++) {
      const y = (row - 1) * CELL, hits = [];
      for (const ring of shape) for (let i = 0; i < ring.length; i++) {
        const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % ring.length];
        if (ay > y !== by > y) hits.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
      }
      hits.sort((a, b) => a - b);
      for (let i = 0; i + 1 < hits.length; i += 2) {
        for (let c = Math.max(1, Math.ceil(hits[i] / CELL) + 1); c <= Math.min(cols - 2, Math.floor(hits[i + 1] / CELL) + 1); c++) grid[row * cols + c] = 1;
      }
    }
  }
  for (const step of [1, cols, 1, cols]) {
    const from = grid;
    grid = from.map((v, i) => (2 * v + (from[i - step] ?? 0) + (from[i + step] ?? 0) + (from[i - 2 * step] ?? 0) + (from[i + 2 * step] ?? 0)) / 6);
  }
  for (let i = 0; i < grid.length; i++) if (i < cols || i >= grid.length - cols || i % cols === 0 || i % cols === cols - 1) grid[i] = 0;
  // Marching squares. Corners are bits 1 2 4 8 from the top left, clockwise; sides are 0-3 from the top.
  const SIDES = { 1: [[3, 0]], 2: [[0, 1]], 3: [[3, 1]], 4: [[1, 2]], 5: [[3, 0], [1, 2]], 6: [[0, 2]], 7: [[3, 2]], 8: [[2, 3]], 9: [[2, 0]], 10: [[0, 1], [2, 3]], 11: [[2, 1]], 12: [[1, 3]], 13: [[1, 0]], 14: [[0, 3]] };
  const segments = [];
  for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols - 1; c++) {
    const v = [grid[r * cols + c], grid[r * cols + c + 1], grid[(r + 1) * cols + c + 1], grid[(r + 1) * cols + c]];
    const code = v.reduce((sum, x, i) => sum | (x > 0.5 ? 1 << i : 0), 0);
    const t = (a, b) => (0.5 - a) / (b - a);
    const point = (side) => [[c + t(v[0], v[1]), r], [c + 1, r + t(v[1], v[2])], [c + t(v[3], v[2]), r + 1], [c, r + t(v[0], v[3])]][side].map((n) => Math.round((n - 1) * CELL * 100) / 100);
    for (const pair of SIDES[code] ?? []) segments.push(pair.map(point));
  }
  // Shapes touching the edge stop half a cell short of it, so pull those points out to the border.
  const snap = ([x, y]) => [x < CELL ? 0 : x > w - CELL ? w : x, y < CELL ? 0 : y > h - CELL ? h : y];
  return join_(segments.filter(([a, b]) => !same(a, b))).filter((r) => same(r[0], r.at(-1))).map((r) => r.map(snap));
}

// ---------- writing ----------

/** Lines as one compact path: an absolute start, then relative steps, in whole units. */
function path(lines, closed) {
  let d = "";
  for (const line of lines) {
    const p = line.map(([x, y]) => [Math.round(x / UNIT), Math.round(y / UNIT)]).filter((q, i, all) => !i || !same(q, all[i - 1]));
    if (closed && p.length > 1 && same(p[0], p.at(-1))) p.pop();
    if (p.length < (closed ? 3 : 2)) continue;
    const steps = p.slice(1).flatMap(([x, y], i) => [x - p[i][0], y - p[i][1]]);
    d += `M${p[0][0]} ${p[0][1]}l${steps.join(" ").replaceAll(" -", "-")}${closed ? "z" : ""}`;
  }
  return d;
}

/** A road's number now and then along it, for the shields. */
function shields(roads, every) {
  const out = [];
  for (const { ref, line } of roads) {
    const mid = line[line.length >> 1];
    if (!out.some((s) => s.ref === ref && Math.hypot(s.at[0] - mid[0], s.at[1] - mid[1]) < every)) out.push({ ref, at: mid });
  }
  return out.map(({ ref, at }) => [ref, ...at.map((n) => Math.round(n / UNIT))]);
}

export function build(lines, areas, box) {
  const { project, size } = projector(box);
  const within = ([x, y]) => x > 0 && y > 0 && x < size[0] && y < size[1];
  const ways = (test) => lines.filter((e) => e.type === "way" && test(e.tags)).map((e) => ({ ref: e.tags.ref?.split(";")[0], line: e.geometry.map(project) }));
  const drawn = (list, tolerance, shortest = 0) => path(join_(list.map((r) => r.line)).flatMap((l) => clipLine(l, size))
    .filter((l) => !shortest || l.reduce((sum, p, i) => sum + (i && Math.hypot(p[0] - l[i - 1][0], p[1] - l[i - 1][1])), 0) > shortest).map((l) => simplify(l, tolerance)), false);
  const shapes = (test) => areas.filter((e) => test(e.tags ?? {})).map((e) => rings(e, project).map((r) => clipRing(r, size)).filter((r) => r.length > 2)).filter((s) => s.length);
  const filled = (list, smallest, tolerance) => path(list.flat().filter((r) => Math.abs(area(r)) > smallest).map((r) => simplify(r, tolerance)), true);

  const road = (...kinds) => ways((t) => kinds.includes(t.highway));
  const built = merge(shapes((t) => /^(residential|industrial|commercial|retail)$/.test(t.landuse)), size);
  const RANK = { city: 0, town: 1, suburb: 2, village: 3 };
  const places = lines.filter((e) => e.type === "node" && e.tags.name).map((e) => ({ e, at: project(e) })).filter(({ at }) => within(at))
    .sort((a, b) => RANK[a.e.tags.place] - RANK[b.e.tags.place] || (Number(b.e.tags.population) || 0) - (Number(a.e.tags.population) || 0))
    .map(({ e, at }) => [e.tags.name, RANK[e.tags.place], ...at.map((n) => Math.round(n / UNIT))]);

  return {
    credit: "© OpenStreetMap contributors", licence: "https://opendatacommons.org/licenses/odbl/1-0/",
    box, size: size.map((n) => Math.round(n / UNIT)), unit: UNIT,
    layers: {
      built: filled([built], 12 * HECTARE, 30),
      wood: filled(shapes((t) => t.natural === "wood" || t.landuse === "forest"), 8 * HECTARE, 20),
      park: filled(shapes((t) => t.leisure), 6 * HECTARE, 15),
      water: filled(shapes((t) => t.natural === "water"), 1.2 * HECTARE, 8),
      river: drawn(ways((t) => t.waterway === "river"), 12, 1500),
      canal: drawn(ways((t) => t.waterway === "canal"), 12, 1500),
      rail: drawn(ways((t) => t.railway), 12, 1500),
      secondary: drawn(road("secondary"), 10),
      primary: drawn(road("primary"), 8),
      trunk: drawn(road("trunk"), 8),
      motorway: drawn(road("motorway"), 8),
    },
    shields: shields([...road("motorway"), ...road("trunk"), ...road("primary")].filter((r) => r.ref && r.line.some(within) && within(r.line[r.line.length >> 1])), 6000),
    places,
  };
}

if (import.meta.main ?? process.argv[1]?.endsWith("make-map.mjs")) {
  const [boxArg, out, flag, cache] = process.argv.slice(2);
  const box = (boxArg ?? "").split(",").map(Number);
  const [s, w, n, e] = box;
  if (box.length !== 4 || !(s < n && w < e) || !out || (flag && (flag !== "--cache" || !cache))) {
    console.error("usage: node scripts/make-map.mjs <south,west,north,east> <out.json> [--cache <dir>]");
    process.exit(1);
  }
  const lines = await overpass("lines", box, cache);
  const areas = await overpass("areas", box, cache);
  const map = build(lines, areas, box);
  const json = JSON.stringify(map);
  await writeFile(out, json);
  const kb = (n) => `${(n / 1024).toFixed(1)} kB`;
  for (const [name, d] of Object.entries(map.layers)) console.log(name.padEnd(10), kb(d.length).padStart(9));
  console.log(`${map.places.length} places, ${map.shields.length} shields\n${kb(json.length)} raw, ${kb(gzipSync(json, { level: 9 }).length)} gzipped`);
}
