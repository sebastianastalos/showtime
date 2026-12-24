// The Cinemas page's map: map.json (made by scripts/make-map.mjs) drawn on a canvas in the
// page's own colours, with a button for each cinema. No tiles and no other server, so nobody
// else learns which area is on screen.

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const mercator = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));

/** A [latitude, longitude] in the map's own units. */
export function project(map, [lat, lon]) {
  const [south, west, north, east] = map.box;
  const [w, h] = map.size;
  return { x: ((lon - west) / (east - west)) * w, y: ((mercator(north) - mercator(lat)) / (mercator(north) - mercator(south))) * h };
}

/**
 * Moves points nearer than `gap` apart just enough to clear each other, evenly and along the
 * line between them, so two cinemas on neighbouring streets both show from far out.
 * @param {{x: number, y: number}[]} points
 */
export function spread(points, gap) {
  const out = points.map(({ x, y }) => ({ x, y }));
  for (let round = 0, touching = true; touching && round < 50; round++) {
    touching = false;
    for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
      const [a, b] = [out[i], out[j]];
      const far = Math.hypot(b.x - a.x, b.y - a.y);
      if (far >= gap - 0.5) continue;
      touching = true;
      const push = (gap - far) / 2;
      const [dx, dy] = far ? [((b.x - a.x) / far) * push, ((b.y - a.y) / far) * push] : [push, 0];
      a.x -= dx; a.y -= dy;
      b.x += dx; b.y += dy;
    }
  }
  return out;
}

// Name, and its width in pixels from furthest out to closest in.
const ROADS = [["secondary", 0.6, 2.6], ["primary", 1.1, 4], ["trunk", 1.5, 4.6], ["motorway", 2.2, 5.4]];
// By importance: weight, size, and the most metres a pixel may cover before it's left out.
const LABELS = [[600, 15, 999], [600, 12.5, 999], [500, 11.5, 24], [500, 11, 24]];
const CLOSEST = 4; // metres per pixel; the lines are too simple to go nearer
const PIN = 44;

/**
 * @param {HTMLElement} box  holds a canvas, a .pins element and [data-zoom] buttons
 * @param {any} map  map.json
 * @param {{id: string, at: [number, number], el: HTMLElement}[]} places
 */
export function createMap(box, map, places) {
  const canvas = box.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const [W, H] = map.size;
  const paths = Object.fromEntries(Object.entries(map.layers).map(([name, d]) => [name, new Path2D(d)]));
  const pins = places.map((p) => ({ ...p, ...project(map, p.at) }));
  const max = map.unit / CLOSEST;
  let w = 0;
  let h = 0;
  let view = { x: W / 2, y: H / 2, k: 0 }; // the point at the centre, and pixels per map unit
  let moved = false; // until someone moves it, every cinema stays in view
  let queued = false;
  let colours = {};
  const colour = (name) => (colours[name] ??= getComputedStyle(box).getPropertyValue(`--m-${name}`).trim());
  const least = () => Math.max(w / W, h / H);

  function look(x, y, k) {
    k = clamp(k, least(), max);
    view = { k, x: clamp(x, w / 2 / k, W - w / 2 / k), y: clamp(y, h / 2 / k, H - h / 2 / k) };
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; draw(); });
  }
  function zoom(by, px = w / 2, py = h / 2) {
    const k = clamp(view.k * by, least(), max);
    const dx = px - w / 2;
    const dy = py - h / 2;
    moved = true;
    look(view.x + dx / view.k - dx / k, view.y + dy / view.k - dy / k, k);
  }
  // Spread around the map's own corner, not the view's, so dragging never shuffles them.
  const spotsAt = (k) => spread(pins.map((p) => ({ x: p.x * k, y: p.y * k })), PIN + 2);
  function fit() {
    const pad = PIN / 2 + 12;
    const side = 52; // the zoom buttons' column, which no pin should start under
    const extent = (k) => {
      const spots = spotsAt(k);
      const xs = spots.map((p) => p.x);
      const ys = spots.map((p) => p.y);
      return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    };
    // Pins moved apart take more room than their places do, and more so the further out.
    let k = map.unit / 12;
    let [l, r, t, b] = extent(k);
    for (let i = 0; i < 12 && k > least(); i++) {
      const by = Math.min((w - pad * 2 - side) / Math.max(r - l, 1), (h - pad * 2) / Math.max(b - t, 1));
      if (by > 0.995) break;
      k = Math.max(k * by, least());
      [l, r, t, b] = extent(k);
    }
    look((l + r + side) / 2 / k, (t + b) / 2 / k, k);
  }

  function draw() {
    if (!w || !h) return;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const { k } = view;
    const mpp = map.unit / k; // metres per pixel
    const close = clamp((Math.log2(50) - Math.log2(mpp)) / (Math.log2(50) - 2), 0, 1); // 0 far, 1 closest
    const left = w / 2 - view.x * k;
    const top = h / 2 - view.y * k;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = colour("land");
    ctx.fillRect(0, 0, w, h);
    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * left, dpr * top);
    for (const name of ["built", "wood", "park", "water"]) {
      ctx.fillStyle = colour(name);
      ctx.fill(paths[name]);
    }
    ctx.lineJoin = ctx.lineCap = "round";
    const line = (name, px, c) => { ctx.lineWidth = px / k; ctx.strokeStyle = colour(c); ctx.stroke(paths[name]); };
    line("river", 1.2 + close * 2.5, "water");
    line("canal", 0.8 + close * 1.5, "water");
    if (mpp < 45) line("rail", 0.6 + close * 0.6, "rail");
    const shown = ROADS.filter(([name]) => name !== "secondary" || mpp < 30).map(([name, a, b]) => [name, a + (b - a) * close]);
    for (const [name, px] of shown) line(name, px + (name === "motorway" ? 2 : 1.4), "case");
    for (const [name, px] of shown) line(name, px, name);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const spots = spotsAt(k).map(({ x, y }) => ({ x: left + x, y: top + y }));
    write(left, top, k, mpp, spots);

    pins.forEach((p, i) => { p.el.style.transform = `translate(${spots[i].x}px, ${spots[i].y}px)`; });
    box.querySelector('[data-zoom="in"]').disabled = k >= max;
    box.querySelector('[data-zoom="out"]').disabled = k <= least() * 1.001;
  }

  // Labels and road numbers, the most important first, each only where there's room.
  function write(left, top, k, mpp, spots) {
    const half = PIN / 2 + 2;
    const taken = spots.map(({ x, y }) => [x - half, y - half, x + half, y + half]);
    taken.push([w - 60, 0, w, 104], [w - 190, h - 28, w, h]); // the zoom buttons and the credit
    const free = (r) => r[0] > 4 && r[1] > 4 && r[2] < w - 4 && r[3] < h - 4 && !taken.some((t) => r[0] < t[2] && r[2] > t[0] && r[1] < t[3] && r[3] > t[1]);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const gap = mpp > 24 ? 16 : 10;
    const place = ([name, rank, px, py]) => {
      const [weight, size, limit] = LABELS[rank];
      const x = left + px * k;
      const y = top + py * k;
      if (mpp > limit || x < 0 || y < 0 || x > w || y > h) return;
      ctx.font = `${weight} ${size}px "Instrument Sans", sans-serif`;
      const wide = ctx.measureText(name).width / 2;
      // On its own spot if that's free, otherwise beside what's there: below, above, right, left.
      const side = wide + 28;
      for (const [dx, dy] of rank < 2 ? [[0, 0], [0, 33], [0, -33], [side, 0], [-side, 0]] : [[0, 0]]) {
        const g = dx || dy ? 3 : gap;
        if (!free([x + dx - wide - g, y + dy - size / 2 - g / 2, x + dx + wide + g, y + dy + size / 2 + g / 2])) continue;
        taken.push([x + dx - wide - gap, y + dy - size / 2 - gap / 2, x + dx + wide + gap, y + dy + size / 2 + gap / 2]);
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = colour("halo");
        ctx.strokeText(name, x + dx, y + dy);
        ctx.fillStyle = colour(rank < 2 ? "label" : "label-2");
        ctx.fillText(name, x + dx, y + dy);
        return;
      }
    };
    map.places.filter((p) => p[1] < 2).forEach(place);
    for (const [ref, px, py] of map.shields) {
      if (!/^M|\(M\)/.test(ref) && mpp > 20) continue;
      ctx.font = '600 10px "Instrument Sans", sans-serif';
      const x = left + px * k;
      const y = top + py * k;
      const wide = ctx.measureText(ref).width / 2 + 4;
      if (!free([x - wide - 6, y - 14, x + wide + 6, y + 14])) continue;
      taken.push([x - wide - 40, y - 30, x + wide + 40, y + 30]);
      ctx.beginPath();
      ctx.roundRect(x - wide, y - 7.5, wide * 2, 15, 3);
      ctx.fillStyle = colour("shield");
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = colour("motorway");
      ctx.stroke();
      ctx.fillStyle = colour("label");
      ctx.fillText(ref, x, y + 0.5);
    }
    map.places.filter((p) => p[1] > 1).forEach(place);
  }

  // ---------- moving it ----------
  // Scrolling the page past the map must not get caught in it: the wheel zooms only with Ctrl
  // held (which is also what a trackpad pinch sends), and a finger's vertical swipe stays the page's.
  const fingers = new Map();
  const spot = (e) => {
    const r = box.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  box.addEventListener("pointerdown", (e) => {
    if (e.button || e.target.closest("button, a")) return;
    box.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, spot(e));
    box.classList.add("moving");
  });
  box.addEventListener("pointermove", (e) => {
    if (!fingers.has(e.pointerId)) return;
    const middle = (list, i) => list.reduce((sum, p) => sum + p[i], 0) / list.length;
    const span = ([a, b]) => Math.hypot(a[0] - b[0], a[1] - b[1]) || 1;
    const before = [...fingers.values()];
    fingers.set(e.pointerId, spot(e));
    const after = [...fingers.values()];
    moved = true;
    look(view.x - (middle(after, 0) - middle(before, 0)) / view.k, view.y - (middle(after, 1) - middle(before, 1)) / view.k, view.k);
    if (after.length === 2) zoom(span(after) / span(before), middle(after, 0), middle(after, 1));
  });
  for (const type of ["pointerup", "pointercancel"]) box.addEventListener(type, (e) => {
    fingers.delete(e.pointerId);
    if (!fingers.size) box.classList.remove("moving");
  });
  box.addEventListener("wheel", (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    zoom(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.004)), ...spot(e));
  }, { passive: false });
  box.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const step = 60 / view.k;
    const pan = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (pan) { moved = true; look(view.x + pan[0], view.y + pan[1], view.k); }
    else if (e.key === "+" || e.key === "=") zoom(1.5);
    else if (e.key === "-") zoom(1 / 1.5);
    else if (e.key === "0") { moved = false; fit(); }
    else return;
    e.preventDefault();
  });
  box.addEventListener("click", (e) => {
    const way = e.target.closest("[data-zoom]")?.dataset.zoom;
    if (way) zoom(way === "in" ? 1.6 : 1 / 1.6);
  });

  // ---------- keeping it drawn ----------
  new ResizeObserver(() => {
    if (!box.clientWidth) return; // the page is hidden
    w = box.clientWidth;
    h = box.clientHeight;
    const dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    if (moved) look(view.x, view.y, view.k);
    else fit();
    draw(); // now, not next frame: resizing a canvas clears it
  }).observe(box);
  const restyle = () => { colours = {}; draw(); };
  new MutationObserver(restyle).observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
  document.fonts?.load('600 12px "Instrument Sans"').then(draw, () => {});

  return {
    /** Marks a cinema's pin, and brings it into view if it isn't. */
    select(id) {
      for (const p of pins) p.el.classList.toggle("on", p.id === id);
      const p = pins.find((pin) => pin.id === id);
      if (!p || !w) return;
      const x = w / 2 + (p.x - view.x) * view.k;
      const y = h / 2 + (p.y - view.y) * view.k;
      if (x < PIN || y < PIN || x > w - PIN || y > h - PIN) look(p.x, p.y, view.k);
    },
  };
}
