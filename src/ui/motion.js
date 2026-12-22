// The page's two authored movements: a film's poster travelling between its card and its own
// page, and popcorn from a star. Everything else is a short CSS transition. Both are extras:
// without View Transitions, or with motion reduced, the page changes at once.

const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
const still = () => reduced?.matches || document.documentElement.classList.contains("reduce");

export function onScreen(el) {
  if (!el?.isConnected) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
}

// ---------- poster ----------

const tagged = new Set();
let latest = 0;
function untag() {
  for (const el of tagged) el.style.viewTransitionName = "";
  tagged.clear();
}
function tag(el) {
  untag(); // two elements with the name at once would cancel the transition
  if (!onScreen(el)) return;
  el.style.viewTransitionName = "film-poster";
  tagged.add(el);
}

// Runs update(), which changes the page and returns where the poster ends up. The update waits
// for the browser to picture the old page, so whatever depends on it belongs inside it.
export function morph(from, update) {
  if (still() || !document.startViewTransition) return void update();
  const run = ++latest;
  tag(from);
  const transition = document.startViewTransition(() => tag(update()));
  transition.ready.catch(() => {}); // skipped, by a hidden tab or a newer one: the page has still changed
  transition.finished.catch(() => {}).then(() => {
    if (run === latest) untag();
  });
}

// ---------- popcorn ----------

const SVG = "http://www.w3.org/2000/svg";
const KERNELS = 9;
const GRAVITY = 950; // px/s²

// One kernel's flight, thrown at angle (0 is right, -90 straight up) from the middle of the star.
export function flight(angle, speed, seconds, spin, steps = 14) {
  const vx = Math.cos((angle * Math.PI) / 180) * speed;
  const vy = Math.sin((angle * Math.PI) / 180) * speed;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const at = i / steps;
    const t = at * seconds;
    return {
      transform: `translate(${(vx * t).toFixed(1)}px, ${(vy * t + (GRAVITY * t * t) / 2).toFixed(1)}px) rotate(${Math.round(spin * at)}deg) scale(${Math.min(1, 0.3 + at * 5).toFixed(2)})`,
      opacity: at < 0.6 ? 1 : Number(((1 - at) / 0.4).toFixed(2)),
    };
  });
}

// star: the control pressed. The kernels sit in the open dialog, if there is one, to be above it.
export function popcorn(star) {
  if (still() || !onScreen(star)) return;
  const { left, top, width, height } = (star.querySelector("svg") ?? star).getBoundingClientRect();
  const layer = document.createElement("div");
  layer.className = "popcorn";
  layer.setAttribute("aria-hidden", "true");
  (star.closest("dialog") ?? document.body).append(layer);
  const flights = Array.from({ length: KERNELS }, (_, i) => {
    const kernel = document.createElementNS(SVG, "svg");
    const use = document.createElementNS(SVG, "use");
    use.setAttribute("href", "#i-kernel");
    kernel.append(use);
    const size = 17 + Math.random() * 8;
    Object.assign(kernel.style, { width: `${size}px`, height: `${size}px`, left: `${left + (width - size) / 2}px`, top: `${top + (height - size) / 2}px` });
    layer.append(kernel);
    const angle = -155 + (130 * i) / (KERNELS - 1) + (Math.random() - 0.5) * 14; // a fan, evenly filled
    const seconds = 0.7 + Math.random() * 0.2;
    return kernel.animate(flight(angle, 210 + Math.random() * 130, seconds, (Math.random() - 0.5) * 540), { duration: seconds * 1000, fill: "both" }).finished;
  });
  Promise.allSettled(flights).then(() => layer.remove());
}

// The star itself swells as they leave it.
export function swell(star) {
  if (still()) return;
  star?.querySelector("svg")?.animate(
    [{ transform: "scale(.8)" }, { transform: "scale(1.35)", offset: 0.4 }, { transform: "scale(1)" }],
    { duration: 320, easing: "cubic-bezier(.2,.7,.2,1)" },
  );
}
