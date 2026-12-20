// Showtime watchlist page. Talks to /api/*, renders the listings guide.
// No framework: the page is small and the CSP allows only same-origin scripts.
import { calendarEvent, withAvailability } from "./booking.js";

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const icon = (id, cls) => `<svg class="${cls}" aria-hidden="true"><use href="#i-${id}"/></svg>`;

const REFRESH_MS = 2 * 60_000;
const PENDING_RETRY_MS = 5_000;
const ERROR_RETRY_MS = 30_000;

const state = {
  data: null, // last /api/films body
  loadError: null,
  fetchedAt: 0,
  q: "",
  filter: "all", // "all" | "rere"
  saving: new Set(), // film keys with a watch POST in flight
  detailsKey: null,
  times: new Map(), // film key -> {data|error|loading, at}
  seats: new Map(), // showtime id -> {v: {available, total} | null, at, loading?}
  timesFormat: "all", // format filter in the open sheet
  timesDay: null,
  screening: null,
  timesShown: null, // film key whose times have faded in since the sheet opened
  barsShown: new Set(), // showtime ids whose fullness bar has already grown in
  scores: new Map(), // film key -> {ratings: [...], at} | {loading: true}
  page: "films",
  period: "upcoming",
  horizon: null,
  search: null,
};

// ---------- dates and text ----------

const pad = (n) => String(n).padStart(2, "0");
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const parseDay = (iso) => {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
};
const fmt = (iso, opts) => parseDay(iso).toLocaleDateString("en-GB", opts);
const shortDay = (iso) => fmt(iso, { weekday: "short", day: "numeric", month: "short" }); // Fri 9 Jan
const longDay = (iso) => fmt(iso, { weekday: "long", day: "numeric", month: "long" }); // Friday 9 January
const dayMonth = (iso) => fmt(iso, { day: "numeric", month: "short" }); // 9 Jan

function clock(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const iso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return iso === todayIso() ? time : `${d.toLocaleDateString("en-GB", { weekday: "short" })} ${time}`;
}

function runtime(min) {
  if (!min) return "";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h}h${m ? ` ${m}m` : ""}` : `${m}m`;
}
// The official BBFC symbol (via ODEON) where there is one, otherwise the rating as text.
function meta(f, size = 16, extra = []) {
  const rating = f.certIcon
    ? `<img class="bbfc" src="${esc(f.certIcon)}" alt="${esc(f.certificate)}" width="${size}" height="${size}" decoding="async">`
    : "";
  const rest = [!f.certIcon && esc(f.certificate), runtime(f.runtime) && esc(runtime(f.runtime)), ...extra].filter(Boolean).join(" · ");
  return rating || rest ? `<span class="inline-flex flex-wrap items-center gap-x-1.5 align-top">${rating}${rest ? `<span>${rest}</span>` : ""}</span>` : "";
}
// Screening dates ODEON added in the last 48 hours.
const fresh = (f) => (f.freshDates?.some((d) => d >= todayIso()) ? `<span class="font-semibold text-base-content">New dates</span>` : "");
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

const norm = (s) =>
  String(s)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// ODEON lists some titles in capitals. Show those in title case; screen readers get the original.
const SMALL = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "in", "of", "on", "or", "the", "to", "vs", "with"]);
function displayTitle(title) {
  if (!/[A-Z]/.test(title) || /[a-z]/.test(title)) return title;
  return title
    .split(/(\s+)/)
    .map((word, i, all) => {
      const bare = word.replace(/[^A-Za-z]/g, "");
      if (!bare) return word;
      if (word.includes(".") || /^[IVXLC]+$/.test(bare) || !/[AEIOUY]/.test(bare)) return word; // A.D., II, BTS
      const lower = word.toLowerCase();
      const first = all.slice(0, i).every((w) => !/[A-Za-z]/.test(w));
      const afterColon = /[:\-–]\s*$/.test(all.slice(0, i).join(""));
      if (!first && !afterColon && SMALL.has(lower.replace(/[^a-z]/g, ""))) return lower;
      return lower.replace(/[a-z]/, (c) => c.toUpperCase());
    })
    .join("");
}
const titleHtml = (f) => {
  const shown = displayTitle(f.title);
  return shown === f.title ? esc(f.title) : `<span aria-hidden="true">${esc(shown)}</span><span class="sr-only">${esc(f.title)}</span>`;
};


// ---------- API ----------

async function post(path, body) {
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const err = await r.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${r.status}`);
  }
}

let timer = null;
function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(load, ms);
}

async function load() {
  try {
    const r = await fetch("/api/films", { cache: "no-store" });
    const body = await r.json().catch(() => ({}));
    if (r.status === 503) {
      renderPending(body.error);
      return schedule(PENDING_RETRY_MS);
    }
    if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
    for (const f of body.films) f._n = norm(f.title);
    body.following ??= [];
    const first = !state.data;
    state.data = body;
    state.loadError = null;
    state.fetchedAt = Date.now();
    first ? renderAll() : keepPlace(renderAll);
    if (first) for (const id of ["#timeline", "#starred"]) $(id).classList.add("fade-in"); // out of the skeleton
    schedule(REFRESH_MS);
  } catch (err) {
    state.loadError = err.message === "Failed to fetch" ? "Can't reach Showtime" : err.message;
    state.data ? renderStatus() : renderLoadError();
    schedule(ERROR_RETRY_MS);
  }
}

function film(key) {
  const local = state.data?.films.find((f) => f.key === key);
  if (local) return local;
  const saved = state.data?.following.find((f) => f.key === key);
  const result = state.search?.films.find((f) => f.key === key) ?? programmeFilms.get(key) ?? state.horizon?.films.find((f) => f.key === key);
  if (!saved && !result) return null;
  return { ...result, ...saved, watched: Boolean(saved) };
}

async function explore(type) {
  const search = type === "search";
  const query = state.q.trim();
  if (!state.data?.discovery || (search && !query)) return;
  const request = { films: [], loading: true, at: Date.now() };
  if (!search) {
    artwork.clear();
    programmeFilms.clear();
  }
  state[type] = request;
  renderTimeline();
  try {
    const response = await fetch(search ? `/api/search?q=${encodeURIComponent(query)}` : "/api/horizon");
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Couldn't load films");
    Object.assign(request, body);
  } catch (err) {
    request.error = err.message;
  }
  request.loading = false;
  if (state[type] === request) keepPlace(renderTimeline);
}

// ---------- scroll and focus preservation ----------

const stickyTop = () => $("#searchbar").offsetHeight + (getComputedStyle($("#browse")).position === "sticky" ? $("#browse").offsetHeight : 0);

// Re-rendering above the reader (the Starred list on a phone) must not move what they're looking at.
function keepPlace(fn, anchorEl = null) {
  let anchor = anchorEl && !anchorEl.closest("dialog") ? anchorEl : null;
  if (!anchor && $("#details").open && state.detailsKey) anchor = $(`#timeline [data-open="${CSS.escape(state.detailsKey)}"]`);
  if (!anchor) {
    const top = stickyTop();
    anchor = $$("#timeline [data-open]").find((el) => el.getBoundingClientRect().bottom > top);
  }
  const zone = anchor?.closest("[data-zone]")?.dataset.zone;
  const key = anchor?.dataset.open ?? anchor?.dataset.star;
  const attr = anchor?.dataset.open ? "data-open" : "data-star";
  const before = anchor?.getBoundingClientRect().top;
  const focused = document.activeElement;
  const focusZone = focused?.closest?.("[data-zone]")?.dataset.zone ?? "timeline";
  const focusSel =
    focused?.dataset?.star || focused?.dataset?.open
      ? `[data-zone="${focusZone}"] [${focused.dataset.star ? "data-star" : "data-open"}="${CSS.escape(focused.dataset.star ?? focused.dataset.open)}"]`
      : null;

  fn();

  if (anchor && !anchor.isConnected && zone) anchor = $(`[data-zone="${zone}"] [${attr}="${CSS.escape(key)}"]`);
  if (anchor?.isConnected) {
    const delta = anchor.getBoundingClientRect().top - before;
    if (Math.abs(delta) > 0.5) window.scrollBy(0, delta);
  }
  if (focusSel && !focused.isConnected) {
    const next = $(focusSel);
    if (next) next.focus({ preventScroll: true });
    else $(`[data-zone="${focusZone}"]`)?.focus({ preventScroll: true });
  }
}

// ---------- rendering ----------

const initial = (f) => (f.title.match(/[\p{L}\p{N}]/u)?.[0] ?? "").toUpperCase();
function posterless(cls, letter, title) {
  return `<span class="poster missing shrink-0 ${cls}" aria-hidden="true"><span class="guide-date">${esc(letter)}</span>${title ? `<span class="missing-title">${esc(displayTitle(title))}</span>` : ""}</span>`;
}

function poster(f, cls) {
  const fallback = f.tmdbPoster && `https://image.tmdb.org/t/p/w342${f.tmdbPoster}`;
  const src = f.poster || fallback;
  if (!src) return posterless(cls, initial(f), f.title);
  const backup = f.poster && fallback ? ` data-fallback="${esc(fallback)}"` : "";
  return `<img class="poster shrink-0 object-cover ${cls}" src="${esc(src)}" alt="" loading="lazy" decoding="async" data-title="${esc(f.title)}" data-initial="${esc(initial(f))}"${backup}>`;
}

function reTag(f) {
  if (!f.reRelease) return "";
  const label = f.distribution?.age ? `${ordinal(f.distribution.age)} anniversary` : "Re-release";
  return `<span class="release-label">${label}${f.originalYear ? " · " + esc(f.originalYear) : ""}</span>`;
}

function bookingState(f) {
  if (f.status === "following") return "track";
  if (f.status !== "bookable") return "await";
  return f.releaseDate?.slice(0, 10) <= todayIso() ? "now" : "sale";
}

function isNewSale(f) {
  return bookingState(f) === "sale" && f.saleSince > Date.now() - 864e5;
}

function bookingLabel(f) {
  const key = bookingState(f);
  const label = { now: "Showing now", sale: "Tickets on sale", await: "Awaiting tickets", track: "Tracking" };
  return `<span class="st st-${key}"><i></i>${label[key]}</span>`;
}

function starButton(f, cls = "") {
  const on = Boolean(f.watched);
  return `<button type="button" class="star-btn btn btn-ghost btn-square size-11 shrink-0 ${cls}" data-star="${esc(f.key)}" aria-pressed="${on}" aria-label="${on ? "Unstar" : "Star"} ${esc(f.title)}">${icon("star", "size-5")}</button>`;
}

function renderAll() {
  renderStatus();
  renderFilter();
  renderRail();
  renderTimeline();
  if ($("#details").open && state.detailsKey) {
    // A background refresh must not drop keyboard focus out of the open sheet.
    const inSheet = $("#d-body").contains(document.activeElement);
    const restore = timesFocus() ?? (document.activeElement.hasAttribute("data-calendar") ? "#details [data-calendar]" :
      document.activeElement.closest("#booking") ? "#booking a" : null);
    renderDetails();
    if (inSheet) ((restore && $(restore)) ?? $("#d-body [data-star]") ?? $("#d-body [data-close]"))?.focus({ preventScroll: true });
  }
  renderSettings();
}

function renderStatus() {
  const d = state.data;
  if (!d) return;
  $("#cinema").textContent = d.cinema;
  $("#s-cinema").textContent = d.cinema;
  $("#sync").textContent = d.checkedAt ? `Checked ${clock(d.checkedAt)}` : "";
  $("#sync").title = d.nextCheckAt ? `Next check ${clock(d.nextCheckAt)}` : "";
  const problem = state.loadError
    ? `${state.loadError}. Showing listings from ${clock(d.checkedAt)}; retrying.`
    : d.lastError
      ? `Checks are failing, so alerts are paused. Listings are from ${clock(d.checkedAt)}.`
      : "";
  $("#sync").classList.toggle("stale", Boolean(problem));
  $("#health-dot").classList.toggle("hidden", !problem);
  $("#open-settings").setAttribute("aria-label", problem ? "Settings (checks are failing)" : "Settings");
  $("#notice").innerHTML = problem
    ? `<div role="alert" class="alert alert-warning alert-soft mb-4 items-start text-sm">${esc(problem)}${
        d.lastError && !state.loadError ? ` <button type="button" class="link font-semibold" data-action="settings">Details</button>` : ""
      }</div>`
    : "";
  renderSettings();
}

function renderFilter() {
  const has = state.data.films.some((f) => f.reRelease);
  const show = has || state.data.reReleases !== "off";
  $("#filter").classList.toggle("hidden", !show);
  if (!show) state.filter = "all";
  for (const b of $$("#filter [data-filter]")) b.setAttribute("aria-pressed", String(b.dataset.filter === state.filter));
}

// ---------- favourites ----------

// Strip and page order: on sale, showing, awaiting (soonest first), tracking.
const FAV_ORDER = { sale: 0, now: 1, await: 2, track: 3 };
const FAV_GROUPS = [
  ["sale", "Tickets on sale", ""],
  ["now", "Showing now", ""],
  ["await", "Awaiting tickets", "Countdown to release"],
  ["track", "Tracking", "Not at your cinema yet"],
];
const FAV_FILTERS = [["all", "All"], ["sale", "On sale"], ["now", "Showing"], ["await", "Awaiting"], ["track", "Tracking"]];
const TIMELINE_DAYS = 70;
let favFilter = "all";

const daysUntil = (iso) => Math.round((parseDay(iso) - parseDay(todayIso())) / 86_400_000);
const countdown = (iso) => {
  const d = daysUntil(iso);
  return d <= 0 ? "Out now" : d === 1 ? "Tomorrow" : `${d} days`;
};

// The date that matters for each state: first screening, release here, or a UK date elsewhere.
function favDate(f) {
  const s = bookingState(f);
  if (s === "sale") return f.firstDate ?? f.releaseDate ?? null;
  if (s === "track") return f.distribution?.date ?? f.ukDate ?? null;
  return f.releaseDate ?? null;
}

function favourites() {
  if (!state.data) return [];
  return [...state.data.films, ...state.data.following]
    .filter((f) => f.watched)
    .sort(
      (a, b) =>
        FAV_ORDER[bookingState(a)] - FAV_ORDER[bookingState(b)] ||
        (favDate(a) ?? "9999").localeCompare(favDate(b) ?? "9999") ||
        a.title.localeCompare(b.title),
    );
}

function railStatus(f) {
  const s = bookingState(f);
  const date = favDate(f);
  if (s === "sale") return date ? `On sale · ${shortDay(date)}` : "On sale";
  if (s === "now") return f.lastDate ? `Until ${shortDay(f.lastDate)}` : f.releaseDate ? `Since ${shortDay(f.releaseDate)}` : "In cinemas";
  if (s === "await") return date ? `${shortDay(date)} · ${countdown(date)}` : "Date TBC";
  if (f.distribution) return `Scheduled · ${dayMonth(f.distribution.date)}`;
  return f.ukDate ? `UK · ${dayMonth(f.ukDate)}` : "UK date TBC";
}

function renderRail() {
  const favs = favourites();
  const newCount = favs.filter((f) => isNewSale(f)).length;
  $("#rail").hidden = !favs.length;
  $("#starred-count").textContent = favs.length ? plural(favs.length, "film") : "";
  const news = $("#starred-news");
  news.textContent = newCount ? `${newCount} just went on sale` : "";
  news.hidden = !newCount;
  $("#starred").innerHTML = favs
    .map(
      (f) => `<li class="fv-item${isNewSale(f) ? " is-new" : ""}">
  <button type="button" class="fv-item-btn" data-open="${esc(f.key)}">
    ${poster(f, "fv-thumb")}
    <span class="fv-item-tx">
      <span class="fv-item-t">${titleHtml(f)}</span>
      <span class="fv-item-d">${railStatus(f)}</span>
      ${bookingLabel(f)}
    </span>
  </button>
</li>`,
    )
    .join("");
  $("#fav-count").textContent = favs.length || "";
}

const favStar = (f) =>
  `<button type="button" class="fv-star" data-star="${esc(f.key)}" aria-pressed="${f.watched}" aria-label="Remove ${esc(f.title)} from favourites">${icon("star", "fv-ic")}</button>`;

function favRow(f) {
  const s = bookingState(f);
  const date = favDate(f);
  let sub;
  let cd = "";
  let action = "";
  if (s === "now") {
    sub = [f.lastDate ? `Showing until ${shortDay(f.lastDate)}` : "In cinemas", fresh(f)].filter(Boolean).join(" · ");
    action = `<button type="button" class="fv-btn fv-only-d" data-open="${esc(f.key)}">Times</button>`;
  } else if (s === "sale") {
    sub = [date ? `${shortDay(date)} · booking open` : "Booking open", fresh(f)].filter(Boolean).join(" · ");
    cd = date ? countdown(date) : "";
    if (f.url) action = `<a class="fv-btn fv-only-d" href="${esc(f.url)}" target="_blank" rel="noopener">Book ${icon("arrow", "fv-ic-xs")}</a>`;
  } else if (s === "await") {
    const kicker = f.reRelease ? `Re-release${f.originalYear ? ` · ${f.originalYear}` : ""}` : "";
    sub = [date ? shortDay(date) : "Date TBC", kicker].filter(Boolean).join(" · ");
    cd = date ? countdown(date) : "";
  } else {
    sub = f.distribution ? `Scheduled for ${shortDay(f.distribution.date)}` : f.ukDate ? `UK release ${shortDay(f.ukDate)}` : "Not listed yet";
    cd = date ? countdown(date) : "UK TBC";
  }
  return `<li class="frow">
  <button type="button" class="fv-art-btn" data-open="${esc(f.key)}" tabindex="-1" aria-hidden="true">${poster(f, "fv-art")}</button>
  <span class="fv-tx"><button type="button" class="fv-title" data-open="${esc(f.key)}">${titleHtml(f)}</button><span class="fv-meta">${sub}</span></span>
  ${cd ? `<span class="fv-cd fv-cd-${s}">${esc(cd)}</span>` : ""}
  ${action}
  ${favStar(f)}
</li>`;
}

function favTimeline(favs) {
  const ticks = [];
  for (let d = 1; d < TIMELINE_DAYS - 2; d += 7) {
    const day = parseDay(todayIso());
    day.setDate(day.getDate() + d);
    ticks.push(`<span class="tl-tick" data-offset="${d}">${esc(day.toLocaleDateString("en-GB", { day: "numeric", month: "short" }))}</span>`);
  }
  const placed = [];
  const marks = favs
    .filter((f) => ["sale", "await"].includes(bookingState(f)) && favDate(f))
    .map((f) => ({ f, d: daysUntil(favDate(f)) }))
    .filter((m) => m.d > 0 && m.d < TIMELINE_DAYS - 1)
    .sort((a, b) => a.d - b.d)
    .map(({ f, d }) => {
      // Each lane needs space for a date label, even on the narrowest timeline.
      let level = placed.findIndex((last) => d - last >= 5);
      if (level < 0) level = placed.length;
      placed[level] = d;
      const s = bookingState(f);
      return `<li class="tl-mark tl-${s}" data-offset="${d}" data-lane="${level}">
  <button type="button" data-open="${esc(f.key)}" aria-label="${esc(f.title)}, ${esc(longDay(favDate(f)))}, ${s === "sale" ? "tickets on sale" : "awaiting tickets"}">
    <span class="lb" aria-hidden="true">${esc(dayMonth(favDate(f)))}</span>
    ${poster(f, "fv-tl-art")}
    <span class="stem" aria-hidden="true"></span>
  </button>
</li>`;
    });
  if (!marks.length) return "";
  return `<section class="fv-section" aria-labelledby="fv-tl-h">
  <div class="fv-sechead"><h2 id="fv-tl-h" class="fv-h3">Next ten weeks</h2><span class="fv-meta">Dates at your cinema</span></div>
  <div class="fv-timeline" data-lanes="${placed.length}">
    <div class="tl-in">
      <div class="tl-axis"></div>
      <div class="tl-today"></div>
      <span class="tl-today-l">Today</span>
      ${ticks.join("")}
      <ul class="tl-marks">${marks.join("")}</ul>
    </div>
  </div>
</section>`;
}

function favHero(f) {
  const date = favDate(f);
  const bits = [date && shortDay(date), meta(f), date && daysUntil(date) > 0 && `${countdown(date)} to go`].filter(Boolean);
  return `<article class="hero-new" aria-labelledby="fv-hero-t">
  <button type="button" class="fv-art-btn" data-open="${esc(f.key)}" tabindex="-1" aria-hidden="true">${poster(f, "fv-hero-art")}</button>
  <div class="fv-hero-tx">
    <span class="fv-hero-state">${bookingLabel(f)}<span class="newb">${f.saleSince ? `New · since ${esc(clock(f.saleSince))}` : "New"}</span></span>
    <div class="fv-hero-title"><h2 id="fv-hero-t" class="fv-h1">${titleHtml(f)}</h2>${favStar(f)}</div>
    <span class="fv-meta">${bits.join(" · ")}</span>
    <div class="fv-actions">
      ${f.url ? `<a class="fv-btn fv-btn-p" href="${esc(f.url)}" target="_blank" rel="noopener">Book tickets ${icon("arrow", "fv-ic-xs")}</a>` : ""}
      <button type="button" class="fv-btn" data-open="${esc(f.key)}">See showtimes</button>
    </div>
  </div>
</article>`;
}

function favEmpty() {
  // Real suggestions only: the next few dated releases here that aren't starred.
  const suggest = (state.data?.films ?? [])
    .filter((f) => !f.watched && (!f.event || state.data.showEvents) && f.status !== "bookable" && f.releaseDate > todayIso())
    .slice(0, 3);
  return `<div class="empty">
  <span class="ic">${icon("star", "fv-ic-lg")}</span>
  <h2 class="fv-h2">Nothing starred yet</h2>
  <p class="fv-lede">Star a film and Showtime will watch your cinema for you, alerting you the moment tickets go on sale.</p>
  <div class="fv-actions fv-center">
    <button type="button" class="fv-btn fv-btn-p" data-page="films">Browse upcoming films</button>
    <button type="button" class="fv-btn" data-page="horizon">Explore On the horizon</button>
  </div>
  ${
    suggest.length
      ? `<div class="fv-suggest">
    <p class="fv-label">Coming soon to follow</p>
    <ul>${suggest
      .map(
        (f) => `<li class="frow">
      <button type="button" class="fv-art-btn" data-open="${esc(f.key)}" tabindex="-1" aria-hidden="true">${poster(f, "fv-art")}</button>
      <span class="fv-tx"><button type="button" class="fv-title" data-open="${esc(f.key)}">${titleHtml(f)}</button><span class="fv-meta">${esc(shortDay(f.releaseDate))}</span></span>
      <button type="button" class="fv-btn fv-btn-sm" data-star="${esc(f.key)}" data-to="on" aria-pressed="false" aria-label="Star ${esc(f.title)}">${icon("star", "fv-ic-sm")}Favourite</button>
    </li>`,
      )
      .join("")}</ul>
  </div>`
      : ""
  }
</div>`;
}

function renderFavourites() {
  const box = $("#timeline");
  if (!box || !state.data) return;
  box.removeAttribute("aria-busy");
  const favs = favourites();
  const counts = { all: favs.length, sale: 0, now: 0, await: 0, track: 0 };
  for (const f of favs) counts[bookingState(f)]++;
  if (favFilter !== "all" && !counts[favFilter]) favFilter = "all";
  const d = state.data;
  const sub = favs.length
    ? [plural(favs.length, "film"), d.checkedAt && `Checked ${clock(d.checkedAt)}`, d.nextCheckAt && `next ${clock(d.nextCheckAt)}`].filter(Boolean).join(" · ")
    : "Films you star appear here";
  const filters = favs.length
    ? `<div class="seg" role="group" aria-label="Filter by booking state">${FAV_FILTERS.map(
        ([id, label]) =>
          `<button type="button" data-fav-filter="${id}" aria-pressed="${favFilter === id}"${id !== "all" && !counts[id] ? " disabled" : ""}>${label}<span class="n">${counts[id]}</span></button>`,
      ).join("")}</div>`
    : "";

  let body;
  if (!favs.length) body = favEmpty();
  else {
    const hero = (favFilter === "all" || favFilter === "sale") && favs.find((f) => isNewSale(f));
    const groups = FAV_GROUPS.filter(([id]) => favFilter === "all" || favFilter === id)
      .map(([id, label, note]) => {
        const rows = favs.filter((f) => bookingState(f) === id && f !== hero);
        if (!rows.length) return "";
        return `<section class="fv-section fv-group" aria-labelledby="fv-g-${id}">
  <div class="fv-sechead"><h2 id="fv-g-${id}" class="fv-ghead fv-st-${id}"><i aria-hidden="true"></i>${label}</h2>${note ? `<span class="fv-meta">${note}</span>` : ""}</div>
  <ul>${rows.map(favRow).join("")}</ul>
</section>`;
      })
      .join("");
    body = `${hero ? favHero(hero) : ""}${favFilter === "all" ? favTimeline(favs) : ""}${groups}`;
  }

  box.innerHTML = `<div class="fv-page" data-fav-page>
  <header class="fv-head">
    <div><h1 class="fv-display">Favourites</h1><p class="fv-meta">${esc(sub)}</p></div>
    ${filters}
  </header>
  ${body}
</div>`;
  // Assign individual CSS properties so positions also work under style-src 'self'.
  const timeline = $(".fv-timeline", box);
  if (timeline) {
    timeline.style.setProperty("--levels", timeline.dataset.lanes - 1);
    for (const item of $$("[data-offset]", timeline)) {
      item.style.left = (Number(item.dataset.offset) / TIMELINE_DAYS) * 100 + "%";
      if (item.dataset.lane) item.style.setProperty("--lvl", item.dataset.lane);
    }
  }
}

document.addEventListener("click", (e) => {
  const t = e.target.closest?.("[data-fav-filter]");
  if (!t || t.disabled) return;
  favFilter = t.dataset.favFilter;
  renderFavourites();
  $(`[data-fav-filter="${CSS.escape(favFilter)}"]`)?.focus({ preventScroll: true });
});

// Search and re-releases span dates. Browsing offers a rolling list plus complete calendar months.
function releaseGroups(films) {
  const months = new Map();
  for (const film of films) {
    const ym = film.releaseDate.slice(0, 7);
    if (!months.has(ym)) months.set(ym, []);
    months.get(ym).push(film);
  }
  return months;
}

function monthTitle(ym, short = false) {
  return fmt(`${ym}-01`, { month: short ? "short" : "long", year: "numeric" });
}

function renderPeriods(periods) {
  const months = $("#months");
  const previous = document.activeElement?.dataset.period;
  const buttons = [...periods].map(([key, films]) => {
    const category = { upcoming: "Upcoming", now: "Showing now" }[key];
    const name = category ?? monthTitle(key);
    const label = category ?? (key.slice(0, 4) === todayIso().slice(0, 4) ? fmt(key + "-01", { month: "long" }) : name);
    return `<button data-period="${esc(key)}" aria-label="${name}, ${plural(films.length, "film")}" aria-pressed="${state.period === key}">
      ${label}<span>${plural(films.length, "film")}</span>
    </button>`;
  }).join("");
  if (months.innerHTML !== buttons) {
    months.innerHTML = buttons;
    const current = $('[aria-pressed="true"]', months);
    if (previous) ($(`[data-period="${CSS.escape(previous)}"]`, months) ?? current).focus({ preventScroll: true });
    if (current.offsetLeft < months.scrollLeft || current.offsetLeft + current.offsetWidth > months.scrollLeft + months.clientWidth) {
      months.scrollLeft = current.offsetLeft - (months.clientWidth - current.offsetWidth) / 2;
    }
  }
  updateMonthStep();
}

function listed() {
  const { films, showEvents } = state.data;
  const today = todayIso();
  const words = norm(state.q).split(" ").filter(Boolean);
  const rere = state.filter === "rere";
  const browsing = !state.q.trim() && !rere;
  $("#periods").hidden = !browsing;
  const shown = films.filter((f) => (words.length || !f.event || showEvents) && (!rere || f.reRelease));
  if (state.q.trim()) return words.length ? shown.filter((f) => words.every((word) => f._n.includes(word))) : [];

  const monthStart = today.slice(0, 7) + "-01";
  const calendar = shown.filter((f) => f.releaseDate >= monthStart);
  if (rere) return shown.filter((f) => f.releaseDate >= monthStart || f.status === "bookable");

  const periods = new Map();
  const now = shown.filter((f) => f.status === "bookable" && f.releaseDate.slice(0, 10) <= today);
  const upcoming = calendar.filter((f) => f.releaseDate >= today);
  if (now.length) periods.set("now", now);
  if (upcoming.length) periods.set("upcoming", upcoming);
  for (const [ym, list] of releaseGroups(calendar)) periods.set(ym, list);
  if (!periods.size) {
    $("#periods").hidden = true;
    return [];
  }
  if (!periods.has(state.period)) state.period = periods.has("upcoming") ? "upcoming" : periods.keys().next().value;
  renderPeriods(periods);
  return periods.get(state.period);
}

function filmRow(f) {
  const day = f.releaseDate?.slice(0, 10);
  const date = day ? (day === todayIso() ? "Today" : shortDay(day)) : discoveryDate(f);
  const external = f.status === "following";
  const spec = external && f.anniversary && !f.distribution && !f.ukDate;
  const status = spec ? "Speculative" : f.distribution ? "Distributor date" : f.ukDate ? "UK cinema date" : "No local listing";
  const action = { now: "See times", sale: "Book tickets", await: "See details", track: "See details" }[bookingState(f)];
  const label = external && (spec || !f.watched) ? `<span class="st st-track"><i></i>${status}</span>` : bookingLabel(f);
  const badge = isNewSale(f) ? "New" : fresh(f) ? "New dates" : "";
  return `<li class="film-entry">
  <button type="button" class="film-row listing-row" data-open="${esc(f.key)}">
    <span class="cover">${poster(f, "rounded-field")}<span class="action-hint" aria-hidden="true">${action}</span></span>
    <span class="film-copy">
      ${reTag(f)}
      <span class="clamp-2 film-title">${titleHtml(f)}</span>
      <span class="film-meta">${meta(f, 16, [esc(date), f.event && "Event"])}</span>
      <span class="film-state">${label}${badge ? `<span class="news-badge">${badge}</span>` : ""}</span>
    </span>
  </button>
  ${starButton(f)}
</li>`;
}

function discoveryDate(f) {
  if (f.distribution) return fmt(f.distribution.date, { day: "numeric", month: "short", year: "numeric" });
  if (f.ukDate) return fmt(f.ukDate, { day: "numeric", month: "short", year: "numeric" });
  if (f.anniversary) return `${f.anniversary} years · ${fmt(f.anniversaryDate, { month: "short", year: "numeric" })}`;
  return f.originalYear ?? "Date unknown";
}

function discoverySection(id, title, note, films) {
  if (!films.length) return "";
  return `<section class="hz-sec" aria-labelledby="${id}">
    <div class="hz-head">
      <h3 tabindex="-1" id="${id}" class="hz-h2">${title}</h3>
      <span class="hz-meta">${plural(films.length, "film")}</span>
    </div>
    ${note ? `<p class="hz-note">${note}</p>` : ""}
    <ol class="catalogue">${films.map((f) => filmRow(f)).join("")}</ol>
  </section>`;
}

const scheduleLink = '<a class="link" href="https://filmdistributorsassociation.com/release-schedule/all-future-releases/" target="_blank" rel="noopener">Film Distributors’ Association</a>';

// ---------- On the horizon ----------

// Programme rows are search targets until the edition is identified. Venue
// links stay separate from the film button and always point at the venue.
const programmeFilms = new Map();
const programmeRows = [];
const artwork = new Map();
let horizonShow = "all"; // "all" | "confirmed" | "speculative"

const hzFullDate = (iso) => fmt(iso, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const hzNearDate = (iso) => (iso.slice(0, 4) === todayIso().slice(0, 4) ? shortDay(iso) : hzFullDate(iso));
const hzTick = '<svg class="hz-tick" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5L20 7"/></svg>';
const hzPin = '<svg class="hz-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';
const hzTag = (tone, label) => `<span class="hz-st hz-st-${tone}"><i aria-hidden="true"></i>${label}</span>`;
const hzEdition = (row) => (row.label?.startsWith(row.title) ? row.label.slice(row.title.length).trim().replace(/^\((.*)\)$/, "$1") : "");
const hzRelease = (f) => f.distribution?.date ?? f.ukDate;

// The same words as the rest of the app: a state is always a colour, a shape and a label.
function hzStatus(f) {
  if (f.status === "bookable") {
    return bookingState(f) === "sale" ? hzTag("sale", "Tickets on sale") : hzTag("now", "Showing now");
  }
  if (f.status === "upcoming") return hzTag("await", "Awaiting tickets");
  return hzTag("track", "Not at your cinema yet");
}

// setWatched flips aria-pressed in place, so the label follows it in CSS.
function hzFollow(f, cls = "") {
  return `<button type="button" class="hz-btn ${cls}" data-star="${esc(f.key)}" aria-pressed="${Boolean(f.watched)}">${icon("star", "hz-star")}<span class="hz-off">Follow</span><span class="hz-on">Following</span></button>`;
}

function hzFind(row, cls = "") {
  return `<button type="button" class="hz-btn ${cls}" data-find="${esc(row.title)}" aria-label="Find ${esc(row.label ?? row.title)} in Showtime">${icon("search", "hz-icon")}Find</button>`;
}

const hzNoArt = (row) => `<span class="hz-none"><span class="hz-none-k">No artwork yet</span><span class="hz-none-t">${esc(displayTitle(row.title))}</span></span>`;

// The poster repeats the title button, so it stays out of the tab order and the accessibility tree.
const hzArtButton = (row) =>
  `<button type="button" class="hz-art hz-open" data-find="${esc(row.title)}" data-art tabindex="-1" aria-hidden="true">${hzNoArt(row)}</button>`;

const hzTitleButton = (row, cls) =>
  `<button type="button" class="hz-open ${cls}" data-find="${esc(row.title)}" aria-label="Find ${esc(row.label ?? row.title)} in Showtime">${titleHtml(row)}</button>`;

const hzRegister = (row) => programmeRows.push(row) - 1;

function hzFeature(row) {
  const edition = hzEdition(row);
  const kicker = ["Featured re-release", row.age && `${ordinal(row.age)} anniversary`, edition && !/anniversary/i.test(edition) && edition]
    .filter(Boolean).join(" · ");
  return `<article class="hz-feature" data-programme="${hzRegister(row)}" aria-labelledby="hz-feat">
    <div class="hz-feature-bg" data-art-bg aria-hidden="true"></div>
    ${hzArtButton(row)}
    <div class="hz-feature-copy">
      <span class="hz-kicker">${esc(kicker)}</span>
      <h3 id="hz-feat" class="hz-display">${hzTitleButton(row, "hz-feature-title")}${row.year ? ` <span class="hz-year">${row.year}</span>` : ""}</h3>
      <p class="hz-body" data-synopsis hidden></p>
      <dl class="hz-facts">
        <div><dt>Re-release</dt><dd><time datetime="${esc(row.date)}">${hzFullDate(row.date)}</time> · UK &amp; Ireland</dd></div>
        ${row.distributor ? `<div><dt>Distributor</dt><dd>${esc(row.distributor)}</dd></div>` : ""}
        <div><dt>At your cinema</dt><dd data-status>${hzTag("track", "Not listed yet")}</dd></div>
      </dl>
      <div class="hz-actions">
        <span data-hz-follow="hz-btn-p">${hzFind(row, "hz-btn-p")}</span>
        <span class="hz-conf">${hzTick}Confirmed by the ${scheduleLink}</span>
      </div>
    </div>
  </article>`;
}

function hzReturn(row) {
  const edition = hzEdition(row);
  const kicker = [row.age ? `${ordinal(row.age)} anniversary` : edition || "Re-release", row.year].filter(Boolean).join(" · ");
  return `<li class="hz-rr" data-programme="${hzRegister(row)}">
    ${hzArtButton(row)}
    <div class="hz-rr-copy">
      <span class="hz-kicker">${esc(kicker)}</span>
      ${hzTitleButton(row, "hz-rr-title")}
      <span class="hz-meta">UK &amp; Ireland from <time datetime="${esc(row.date)}">${hzNearDate(row.date)}</time>${row.distributor ? ` · ${esc(row.distributor)}` : ""}</span>
      <span data-status>${hzTag("track", "Not at your cinema yet")}</span>
      <span class="hz-actions"><span data-hz-follow="hz-btn-sm">${hzFind(row, "hz-btn-sm")}</span><span class="hz-conf">${hzTick}Confirmed</span></span>
    </div>
  </li>`;
}

function hzProgrammeRow(row) {
  const edition = hzEdition(row);
  const credit = row.venues ? venueLinks(row.venues) : row.years ? `Shown here in ${row.years.join(", ")}` : esc(row.distributor ?? "");
  return `<li class="hz-pg" data-programme="${hzRegister(row)}">
    ${hzArtButton(row)}
    <div class="hz-pg-film">
      ${hzTitleButton(row, "hz-pg-title")}
      ${edition ? `<span class="hz-meta">${esc(edition)}</span>` : ""}
    </div>
    <div class="hz-pg-where">${credit}</div>
    <span class="hz-pg-action" data-hz-follow="hz-btn-sm">${hzFind(row, "hz-btn-sm")}</span>
  </li>`;
}

const hzProgrammeList = (rows, where) =>
  `<ul class="hz-pgs"><li class="hz-pg-head" aria-hidden="true"><span></span><span>Film</span><span>${where}</span><span></span></li>${rows.map(hzProgrammeRow).join("")}</ul>`;

function applyArtwork(card, row, match) {
  if (!card.isConnected || !match) return;
  if (match.tmdbPoster) {
    const art = { ...row, tmdbPoster: match.tmdbPoster };
    for (const slot of $$("[data-art]", card)) slot.innerHTML = poster(art, "hz-poster");
    const bg = $("[data-art-bg]", card);
    if (bg) bg.innerHTML = `<img src="https://image.tmdb.org/t/p/w500${esc(match.tmdbPoster)}" alt="" decoding="async">`;
  }
  // Only a dated distributor row is specific enough to follow.
  if (!match.tmdbId || !row.date) return;
  const local = state.data.films.find((f) => f.tmdbId === match.tmdbId);
  programmeFilms.set(match.key, { ...match, distribution: row });
  const target = local ?? film(match.key);
  for (const button of $$(".hz-open", card)) {
    delete button.dataset.find;
    button.dataset.open = target.key;
    if (!button.hasAttribute("aria-hidden")) button.setAttribute("aria-label", `Details for ${row.label ?? row.title}`);
  }
  const synopsis = $("[data-synopsis]", card);
  const text = local?.synopsis || match.synopsis;
  if (synopsis && text) {
    synopsis.textContent = text;
    synopsis.hidden = false;
  }
  const status = $("[data-status]", card);
  if (status) status.innerHTML = hzStatus(target);
  const follow = $("[data-hz-follow]", card);
  if (follow) follow.innerHTML = hzFollow(target, follow.dataset.hzFollow);
}

const artObserver = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting || !target.isConnected) continue;
    artObserver.unobserve(target);
    const row = programmeRows[target.dataset.programme];
    const query = new URLSearchParams({ title: row.title });
    if (row.year) query.set("year", row.year);
    const url = `/api/programme-art?${query}`;
    if (!artwork.has(url)) {
      if (artwork.size >= 256) artwork.delete(artwork.keys().next().value);
      artwork.set(url, fetch(url).then((r) => {
        if (!r.ok) throw new Error();
        return r.json();
      }).catch(() => {
        artwork.delete(url);
        return null;
      }));
    }
    artwork.get(url).then((match) => applyArtwork(target, row, match));
  }
}, { rootMargin: "320px 0px" });

function scheduledReturns(rows) {
  if (rows.length < 1) return "";
  return `<section class="hz-sec" aria-labelledby="hz-returns">
    <div class="hz-head">
      <h3 tabindex="-1" id="hz-returns" class="hz-h2">Re-releases &amp; restorations</h3>
      <span class="hz-meta">Dated for UK &amp; Ireland cinemas · local screenings unconfirmed</span>
    </div>
    <ul class="hz-rrs">${rows.map(hzReturn).join("")}</ul>
  </section>`;
}

function venueLinks(venues) {
  return venues.map((v) => `<a class="link link-hover" target="_blank" rel="noopener" href="${esc(v.url)}">${esc(v.name)}${v.stale ? " (cached)" : ""} ${icon("arrow", "inline size-3")}</a>`).join(" · ");
}

// The area comes from NEARBY_AREA ("in <area>") when set, else "nearby".
const nearbyWhere = (data) => (data.area ? `in ${esc(data.area)}` : "nearby");

function nearbySection(data) {
  if (!data) return "";
  const { titles, missing } = data;
  const where = nearbyWhere(data);
  const open = $("#nearby-more")?.open;
  return `<section class="hz-sec" aria-labelledby="hz-nearby">
    <div class="hz-head">
      <h3 tabindex="-1" id="hz-nearby" class="hz-h2">Screening ${where}</h3>
      <span class="hz-meta">${plural(titles.length, "film")} at independent and repertory cinemas · open a cinema for times</span>
    </div>
    ${missing.length ? `<p class="hz-note" role="status">Listings unavailable for ${esc(missing.join(" and "))}.</p>` : ""}
    ${titles.length ? hzProgrammeList(titles.slice(0, 8), "Showing at") : `<p class="hz-empty">Nothing listed ${where} right now.</p>`}
    ${titles.length > 8 ? `<details id="nearby-more" class="hz-more" ${open ? "open" : ""}><summary>More ${where} (${titles.length - 8})</summary>${hzProgrammeList(titles.slice(8), "Showing at")}</details>` : ""}
  </section>`;
}

function historySection(history) {
  if (!history) return "";
  const { weekly, seasonal } = history;
  if (!weekly && !seasonal.length) return "";
  return `<section class="hz-sec" aria-labelledby="hz-history">
    <div class="hz-head">
      <h3 tabindex="-1" id="hz-history" class="hz-h2">Local patterns</h3>
      ${hzTag("track", "From past listings")}
    </div>
    ${weekly ? `<p class="hz-note">Showtime first spotted ${weekly.count} of the last ${weekly.total} weekly programmes on a <strong>${esc(weekly.weekday)}</strong>. The median time on that day was <strong>${esc(weekly.time)}</strong> UK time.</p>` : ""}
    ${seasonal.length ? `<p class="hz-note">These titles have played here in the same month in previous years. A return is unconfirmed.</p>${hzProgrammeList(seasonal, "Previous years")}` : ""}
  </section>`;
}

function hzUk(films) {
  if (!films.length) return "";
  const months = new Map();
  for (const f of films) {
    const ym = hzRelease(f).slice(0, 7);
    months.set(ym, [...(months.get(ym) ?? []), f]);
  }
  return `<section class="hz-sec" aria-labelledby="hz-uk">
    <div class="hz-head">
      <h3 tabindex="-1" id="hz-uk" class="hz-h2">Coming to UK cinemas</h3>
      <span class="hz-meta">National dates from TMDB and UK &amp; Ireland distributors · star to follow</span>
    </div>
    ${[...months].map(([ym, list]) => `<h4 class="hz-month">${monthTitle(ym)}</h4>
    <ol class="catalogue">${list.map((f) => filmRow(f)).join("")}</ol>`).join("")}
  </section>`;
}

function hzPossible(films) {
  if (!films.length) return "";
  return `<section class="hz-sec" aria-labelledby="hz-possible">
    <div class="hz-head">
      <h3 tabindex="-1" id="hz-possible" class="hz-h2">Possible anniversary returns</h3>
      ${hzTag("track", "Speculative · nothing announced")}
    </div>
    <div class="speculative"><ol class="catalogue">${films.map((f) => filmRow(f)).join("")}</ol></div>
    <aside class="hz-how" aria-label="How these are chosen">
      <span class="hz-how-t">How these are chosen</span>
      <p>Well-known films from TMDB that reach a round-number anniversary in the next six months. Nothing has been announced. Follow one and Showtime alerts you if a UK cinema date or a local screening appears.</p>
    </aside>
  </section>`;
}

function hzPrompt(type, request, search) {
  const action = search && !request ? `Search TMDB for “${esc(state.q.trim())}”` : "Try again";
  return `<div class="hz-prompt">
    <p>${request ? esc(request.error) : "Find a film before ODEON lists it and star it for alerts."}</p>
    <button type="button" data-explore="${type}" class="hz-btn">${icon("search", "hz-icon")}${action}</button>
  </div>`;
}

const hzChecking = '<p class="hz-status" role="status"><span class="loading loading-spinner loading-sm"></span>Checking TMDB…</p>';

function hzSearch(request, saved, more, discovery) {
  const note = discovery ? "We'll check for UK cinema dates and local tickets." : "Follow checks need a TMDB key. Your saved films are still here.";
  const html = discoverySection("following", "You're following", note, saved);
  if (!discovery) return html;
  if (!request || request.error) return html + hzPrompt("search", request, true);
  if (request.loading) return html + hzChecking;
  const partial = request.partial ? '<p role="status" class="hz-note">Some TMDB results are temporarily unavailable. <button type="button" class="hz-link" data-explore="search">Try again</button></p>' : "";
  if (!more.length) return html + partial + '<p class="hz-empty" role="status">No additional matches on TMDB.</p>';
  return html + partial + discoverySection("elsewhere", "More films on TMDB",
    "Star a film to follow it before ODEON lists it. Years refer to the original release.", more);
}

function hzPage(request, saved, more, discovery) {
  const nearby = state.data.nearby;
  const ready = discovery && request && !request.loading && !request.error;
  const notices = [];
  if (!discovery) notices.push('<p class="hz-note" role="status">Follow checks need a TMDB key. Your saved films are still here.</p>');
  else if (!request || request.error) notices.push(hzPrompt("horizon", request, false));
  else if (request.loading) notices.push(hzChecking);
  else {
    if (request.partial) notices.push('<p role="status" class="hz-note">Some TMDB results are temporarily unavailable. <button type="button" class="hz-link" data-explore="horizon">Try again</button></p>');
    if (request.scheduleUnavailable || request.scheduleStale) notices.push(`<p class="hz-note" role="status">${request.scheduleStale ? "Using the last distributor schedule." : "Distributor schedule temporarily unavailable."}</p>`);
  }

  const returns = ready ? [...(request.returns ?? [])].sort((a, b) => a.date.localeCompare(b.date)) : [];
  const pool = [...saved, ...more];
  const releases = pool.filter((f) => hzRelease(f)).sort((a, b) => hzRelease(a).localeCompare(hzRelease(b)));
  const possible = pool.filter((f) => f.anniversary && !hzRelease(f)).sort((a, b) => a.anniversaryDate.localeCompare(b.anniversaryDate));
  const patterns = historySection(state.data.history);

  const confirmed = (returns.length ? hzFeature(returns[0]) : "") + scheduledReturns(returns.slice(1))
    + nearbySection(nearby) + hzUk(releases);
  const speculative = hzPossible(possible) + patterns;

  const view = $("#listings")?.dataset.view === "grid" ? "grid" : "list";
  const show = (value, label) => `<button type="button" data-hz-show="${value}" aria-pressed="${horizonShow === value}">${label}</button>`;
  const layout = (value, label, path) =>
    `<button type="button" data-view="${value}" aria-pressed="${view === value}" aria-label="${label}" title="${label}"><svg class="hz-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">${path}</svg></button>`;
  const quiet = (text) => (ready || !discovery ? `<p class="hz-empty" role="status">${text}</p>` : "");

  return `<div class="hz" data-show="${horizonShow}">
    <header class="hz-top">
      <div class="hz-intro">
        <h2 class="hz-title">On the horizon</h2>
        <p class="hz-lede">Re-releases, nearby repertory and new UK films. Follow anything and Showtime tells you when it reaches your cinema.</p>
      </div>
      <div class="hz-controls">
        <div class="hz-seg" role="group" aria-label="Certainty">
          ${show("all", "Everything")}${show("confirmed", "Confirmed")}${show("speculative", "Speculative")}
        </div>
        ${nearby ? `<button type="button" class="hz-chip" data-jump="hz-nearby">${hzPin}${nearby.area ? `In ${esc(nearby.area)}` : "Nearby"}</button>` : ""}
        <div class="hz-seg" role="group" aria-label="Film layout">
          ${layout("list", "List view", '<path d="M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11"/>')}${layout("grid", "Poster grid", '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>')}
        </div>
      </div>
    </header>
    ${notices.join("")}
    <div class="hz-group" data-certainty="confirmed">${confirmed || quiet("No confirmed releases to show just yet.")}</div>
    <div class="hz-group hz-group-spec" data-certainty="speculative">${speculative || quiet("No speculative returns right now.")}</div>
    <p class="hz-sources">UK &amp; Ireland re-release dates from the ${scheduleLink}. Film details and national dates from <a class="link" href="https://www.themoviedb.org/" target="_blank" rel="noopener">TMDB</a>. A screening is only confirmed for your cinema once ODEON lists it.</p>
  </div>`;
}

function discoveryResults(search) {
  const request = state[search ? "search" : "horizon"];
  const { following, films, discovery } = state.data;
  const query = norm(state.q);
  // Keep match metadata when an anniversary suggestion has already been followed.
  const saved = following
    .filter((f) => !search || (query ? norm(f.title).includes(query) : f.title.includes(state.q.trim())))
    .map((f) => {
      const candidate = request?.films.find((item) => item.tmdbId === f.tmdbId);
      return candidate ? { ...candidate, ...f, ukDate: f.ukDate ?? candidate.ukDate, distribution: f.distribution ?? candidate.distribution } : f;
    });
  const known = new Set([...films, ...following].map((f) => f.tmdbId));
  const more = (request?.films ?? []).filter((f) => !known.has(f.tmdbId));
  return search
    ? `<div class="hz hz-search">${hzSearch(request, saved, more, discovery)}</div>`
    : hzPage(request, saved, more, discovery);
}

// Horizon controls. Layout buttons also reach the shared data-view handler.
document.addEventListener("click", (e) => {
  const t = e.target.closest?.(".hz button");
  if (!t) return;
  const page = t.closest(".hz");
  if (t.dataset.hzShow) {
    horizonShow = t.dataset.hzShow;
    page.dataset.show = horizonShow;
    for (const b of $$("[data-hz-show]", page)) b.setAttribute("aria-pressed", String(b === t));
  } else if (t.dataset.view) {
    for (const b of $$(".hz [data-view]")) b.setAttribute("aria-pressed", String(b.dataset.view === t.dataset.view));
  } else if (t.dataset.jump && horizonShow === "speculative") {
    // The nearby section is confirmed: show it before the shared handler scrolls to it.
    horizonShow = page.dataset.show = "all";
    for (const b of $$("[data-hz-show]", page)) b.setAttribute("aria-pressed", String(b.dataset.hzShow === "all"));
  }
});

function renderTimeline() {
  artObserver.disconnect();
  programmeRows.length = 0;
  const el = $("#timeline");
  el.removeAttribute("aria-busy");
  const home = state.page === "films";
  const search = Boolean(state.q.trim());
  const filtered = search || state.filter === "rere";
  document.body.dataset.page = state.page;
  document.body.classList.toggle("filtered", filtered);
  $("#browse").hidden = !home;
  $("#settings").hidden = state.page !== "settings";
  $("#listings").hidden = state.page === "settings";
  $(".sr-only[href]").href = state.page === "settings" ? "#settings" : "#listings";
  for (const b of $$(".site-nav button, #open-settings")) {
    if (b.dataset.page === state.page) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  document.title = ({ films: "Films", favourites: "Favourites", horizon: "On the horizon", settings: "Settings" })[state.page] + " · Showtime";
  if (state.page === "settings") return;
  if (state.page === "favourites") return renderFavourites();
  if (state.page === "horizon") {
    const retry = state.horizon?.partial || state.horizon?.error || state.horizon?.scheduleUnavailable || state.horizon?.scheduleStale;
    if (state.data.discovery && (!state.horizon || Date.now() - state.horizon.at > (retry ? 1 : 12) * 3600_000)) return explore("horizon");
    el.innerHTML = discoveryResults(false);
    if (state.data.discovery) {
      for (const card of $$("[data-programme]", el)) artObserver.observe(card);
    }
    return;
  }
  const films = listed();
  const result = $("#result-count");
  result.hidden = !filtered;
  result.textContent = filtered ? search ? `${films.length} at ODEON` : plural(films.length, "re-release") : "";
  const extra = search && state.filter === "all" ? discoveryResults(true) : "";
  if (!films.length) {
    const msg = search
      ? `No matching ODEON listings for “${esc(state.q.trim())}”.`
      : state.filter === "rere"
        ? "No re-releases announced right now. They usually appear a few weeks before they open."
        : "Nothing announced yet. ODEON adds films a few weeks to months ahead.";
    el.innerHTML = `<div class="empty-list"><p>${msg}</p>${filtered ? '<button class="btn" data-page="films">Clear search and filters</button>' : ""}</div>` + extra;
    return;
  }
  const now = !filtered && state.period === "now";
  const groups = now || search ? new Map([["results", films]]) : releaseGroups(films);
  const listings = [...groups].map(([ym, list]) => {
    const title = search ? `Results for “${esc(state.q.trim())}”` : now ? "Showing now" : monthTitle(ym);
    const sale = list.filter((f) => bookingState(f) === "sale").length;
    return `<section class="month-group" aria-labelledby="m-${esc(ym)}">
      <div class="month-head"><h2 id="m-${esc(ym)}">${title}</h2>
        <span>${plural(list.length, "film")}${sale ? ` · ${sale} on sale` : ""}</span>
      </div>
      <ol class="catalogue">${list.map(filmRow).join("")}</ol>
    </section>`;
  }).join("");
  el.innerHTML = listings + extra;
}

function renderPending(error) {
  const failed = error?.startsWith("First check failed");
  $("#timeline").innerHTML = `<div class="py-12 text-center">
  ${failed ? "" : `<span class="loading loading-spinner loading-md text-base-content/60" aria-hidden="true"></span>`}
  <p class="mt-3 font-semibold">${failed ? "The first check failed" : "Fetching ODEON's listings"}</p>
  <p class="mx-auto mt-1 max-w-sm text-sm text-base-content/70">${
    failed ? esc(error.replace(/^First check failed:\s*/, "")) + ". Retrying shortly." : "This is the first check since Showtime started. The page fills in by itself."
  }</p>
</div>`;
  $("#starred").innerHTML = "";
}

function renderLoadError() {
  $("#timeline").innerHTML = `<div class="py-12 text-center">
  <p class="font-semibold">Couldn't load the listings</p>
  <p class="mt-1 text-sm text-base-content/70">${esc(state.loadError)}.</p>
  <button type="button" class="btn btn-sm mt-4" data-action="retry">Try again</button>
</div>`;
}

// ---------- details sheet ----------

function detailsStatus(f) {
  // The booking state as colour + shape + words: { tone: now|sale|await|track, label, sub }.
  const today = todayIso();
  if (f.status === "bookable") {
    const range =
      f.firstDate && f.lastDate && f.firstDate !== f.lastDate
        ? `Screenings ${dayMonth(f.firstDate)} – ${dayMonth(f.lastDate)}`
        : f.firstDate
          ? `Screening ${longDay(f.firstDate)}`
          : "";
    return bookingState(f) === "sale"
      ? { tone: "sale", label: "Tickets on sale", sub: range }
      : { tone: "now", label: "Showing now", sub: range };
  }
  if (f.status === "following") {
    if (f.distribution || f.ukDate) return { tone: "track", label: "Not at your cinema yet", sub: `UK cinema date · ${discoveryDate(f)}` };
    if (f.anniversary) {
      return { tone: "track", label: "Speculative", sub: `${f.anniversary} years in ${fmt(f.anniversaryDate, { month: "long", year: "numeric" })} · nothing announced` };
    }
    return f.watched
      ? { tone: "track", label: "Tracking", sub: "Following for future ODEON screenings" }
      : { tone: "track", label: "Not at your cinema yet", sub: "No current ODEON listing" };
  }
  const day = f.releaseDate.slice(0, 10);
  return day > today
    ? { tone: "await", label: "Awaiting tickets", sub: `ODEON lists ${longDay(day)} · ${daysAway(day)}` }
    : { tone: "await", label: "Awaiting times", sub: `Released ${dayMonth(day)} · no screenings here yet` };
}

function daysAway(iso) {
  const days = daysUntil(iso);
  return days <= 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}

const ordinal = (n) => {
  const v = Number(n);
  const end = v % 100 >= 11 && v % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][v % 10] ?? "th";
  return `${v}${end}`;
};

const statusBadge = (st) => `<span class="fd-st fd-st-${st.tone}"><i aria-hidden="true"></i>${st.label}</span>`;

// The film page's poster: TMDB's larger size where ODEON has none, a typeset tile where neither has one.
function filmArt(f) {
  const tmdb = f.tmdbPoster && `https://image.tmdb.org/t/p/w780${f.tmdbPoster}`;
  const src = f.poster || tmdb;
  if (!src) return `<span class="fd-art fd-art-none" aria-hidden="true"><span>No artwork yet</span><b>${esc(displayTitle(f.title))}</b></span>`;
  const backup = f.poster && tmdb ? ` data-fallback="${esc(tmdb)}"` : "";
  const set = f.poster ? "" : ` srcset="https://image.tmdb.org/t/p/w342${esc(f.tmdbPoster)} 342w, ${esc(tmdb)} 780w" sizes="(max-width: 760px) 128px, 300px"`;
  return `<img class="poster fd-art" src="${esc(src)}"${set} alt="" decoding="async" data-initial="${esc(initial(f))}"${backup}>`;
}
const artSrc = (f) => f.poster || (f.tmdbPoster && `https://image.tmdb.org/t/p/w342${f.tmdbPoster}`) || "";

function calendarButton(showing = false) {
  const label = showing ? "Add to calendar" : "Add release date to calendar";
  return `<button type="button" data-calendar class="fd-btn fd-calendar" aria-label="${label}" title="${label}">
    <svg aria-hidden="true" class="fd-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-9 3v5m-2.5-2.5h5"/></svg>
    <span>${label}</span></button>`;
}

function renderDetails() {
  const f = film(state.detailsKey);
  if (!f) return $("#details").close();
  const data = state.data;
  const nearby = data.nearby?.titles.find((item) => norm(item.title) === norm(f.title) && norm(f.title));
  const bookable = f.status === "bookable";
  const following = f.status === "following";
  const speculative = following && f.anniversary && !f.distribution && !f.ukDate;
  const st = detailsStatus(f);
  const newDates = f.freshDates?.some((d) => d >= todayIso());
  const bg = artSrc(f);
  const year = f.reRelease && f.originalYear ? ` <span class="fd-year">${esc(f.originalYear)}</span>` : "";
  const metaLine = meta(f, 20, [f.event && "Event"]);
  const kicker = following ? "On the horizon" : esc(data.cinema);
  const reKick = f.reRelease ? `<p class="fd-kick">${f.distribution?.age ? ordinal(f.distribution.age) + " anniversary" : "Re-release"}</p>` : "";

  // Starring is the one alert control the backend has; it's the main next step until a film is bookable.
  const star = `<button type="button" class="fd-btn${!f.watched && !bookable ? " fd-btn-p" : ""}" data-star="${esc(f.key)}" aria-pressed="${f.watched}">${icon("star", "fd-i fd-star")}${
    f.watched ? "Starred" : bookable ? "Star" : "Star and alert me"
  }</button>`;
  const trailer = f.trailer
    ? `<a class="fd-btn fd-only-m" href="${esc(f.trailer)}" target="_blank" rel="noopener">${icon("play", "fd-i")}Trailer</a>`
    : "";
  const page = !bookable
    ? `<a class="fd-btn fd-btn-g" href="${esc(f.url)}" target="_blank" rel="noopener">${following ? "TMDB" : "ODEON"} page${icon("arrow", "fd-i")}</a>`
    : "";

  const facts = [];
  if (bookable && f.firstDate) {
    facts.push(["Screenings", f.lastDate && f.lastDate !== f.firstDate ? `${dayMonth(f.firstDate)} – ${dayMonth(f.lastDate)}` : longDay(f.firstDate)]);
  } else if (!following && f.releaseDate) {
    facts.push(["ODEON date", fmt(f.releaseDate, { weekday: "short", day: "numeric", month: "short", year: "numeric" })]);
  }
  if (f.distribution || f.ukDate) {
    facts.push(["UK & Ireland release", `${discoveryDate(f)}${f.distribution && data.scheduleStatus === "stale" ? " (cached)" : ""}`]);
  }
  if (f.reRelease && f.originalYear) facts.push(["Original release", esc(f.originalYear)]);
  if (f.distribution) facts.push(["Distributor", esc(f.distribution.distributor)]);
  facts.push(["Running time", f.runtime ? `${f.runtime} minutes` : "To be confirmed"]);
  if (f.distribution) facts.push(["Source", scheduleLink]);

  const alertLine = f.watched
    ? `${icon("star", "fd-i fd-star-on")}Starred · Discord will ping you when tickets go on sale.`
    : "Star it and Discord will ping you the moment tickets go on sale.";
  let section = "";
  if (bookable) {
    section = `<section class="fd-section fd-showtimes" aria-labelledby="d-times-h">
      <div class="fd-sec-head"><h2 id="d-times-h" class="fd-h2">Showtimes</h2><span class="fd-meta">End times are when the film finishes</span></div>
      <div id="d-times"></div>
      <div id="booking" class="fd-bookbar"></div>
    </section>`;
  } else if (!following) {
    section = `<section class="fd-section" aria-labelledby="d-wait-h"><div class="fd-panel">
      ${statusBadge(st)}
      <h2 id="d-wait-h" class="fd-h2">${st.label === "Awaiting tickets" ? "Tickets aren’t on sale yet" : "No screenings here yet"}</h2>
      <p class="fd-panel-p">${esc(data.cinema)} lists ${titleHtml(f)} for ${longDay(f.releaseDate)}${f.releaseDate.slice(0, 10) > todayIso() ? `, ${daysAway(f.releaseDate)}` : ""}. No showtimes are listed yet.</p>
      <p class="fd-alert-line">${alertLine}</p>
      ${f.releaseDate.slice(0, 10) >= todayIso() ? calendarButton() : ""}
      ${data.checkedAt ? `<p class="fd-label">ODEON last checked ${clock(data.checkedAt)}${data.nextCheckAt ? ` · next ${clock(data.nextCheckAt)}` : ""}</p>` : ""}
    </div></section>`;
  } else {
    const title = f.distribution || f.ukDate ? "Coming to UK cinemas" : speculative ? `A possible ${ordinal(f.anniversary)} anniversary return` : "Not listed yet";
    const why = f.distribution
      ? `${esc(f.distribution.distributor)} has dated it for UK &amp; Ireland on ${discoveryDate(f)}. It isn’t listed at ${esc(data.cinema)} yet.`
      : f.ukDate
        ? `It has a UK cinema date of ${discoveryDate(f)}. No local screenings are announced yet.`
        : speculative
          ? `${esc(f.anniversary)} years in ${fmt(f.anniversaryDate, { month: "long", year: "numeric" })}. A return to cinemas is unconfirmed.`
          : `There’s no current listing at ${esc(data.cinema)}.`;
    section = `<section class="fd-section" aria-labelledby="d-track-h"><div class="fd-panel">
      ${statusBadge(st)}
      <h2 id="d-track-h" class="fd-h2">${title}</h2>
      <p class="fd-panel-p">${why}</p>
      ${hzRelease(f) >= todayIso() ? calendarButton() : ""}
      ${nearby ? `<p class="fd-panel-p">Same title listed at ${venueLinks(nearby.venues)}. Check the edition and times with the cinema.</p>` : ""}
      <p class="fd-alert-line">${f.watched ? `${icon("star", "fd-i fd-star-on")}Following. We’ll check for UK dates and local tickets.` : `Star it to follow, and we’ll tell you if it comes to ${esc(data.cinema)}.`}</p>
    </div></section>`;
  }

  $("#d-body").innerHTML = `<div class="fd">
  <div class="fd-backdrop" aria-hidden="true">${bg ? `<img src="${esc(bg)}" alt="" decoding="async">` : ""}</div>
  <div class="fd-wrap">
    <button type="button" class="fd-back" data-close>${icon("chevron", "fd-i fd-chev")}Back</button>
    <div class="fd-grid">
      <aside class="fd-side">
        <div class="fd-poster${speculative ? " fd-spec" : ""}">${filmArt(f)}</div>
        <div class="fd-sum fd-only-m">
          ${statusBadge(st)}
          ${metaLine ? `<p class="fd-meta">${metaLine}</p>` : ""}
          ${st.sub ? `<p class="fd-meta">${esc(st.sub)}</p>` : ""}
        </div>
        ${f.trailer ? `<a class="fd-trailer fd-only-d" href="${esc(f.trailer)}" target="_blank" rel="noopener">
          <span class="fd-trailer-art">${bg ? `<img src="${esc(bg)}" alt="" decoding="async">` : ""}<span class="fd-play">${icon("play", "fd-i")}</span></span>
          <span class="fd-trailer-l">Watch the trailer${icon("arrow", "fd-i")}</span>
        </a>` : ""}
      </aside>
      <div class="fd-main">
        <header class="fd-head">
          <p class="fd-where fd-only-d">${kicker}</p>
          ${reKick}
          <h1 id="d-title" class="fd-title">${titleHtml(f)}${year}</h1>
          ${metaLine ? `<p class="fd-meta fd-big fd-only-d">${metaLine}</p>` : ""}
          <p class="fd-status fd-only-d">${statusBadge(st)}${st.sub ? `<span class="fd-meta">${esc(st.sub)}</span>` : ""}${newDates ? `<span class="fd-newb">New dates</span>` : ""}</p>
          ${newDates ? `<p class="fd-only-m"><span class="fd-newb">New dates</span></p>` : ""}
          <div class="fd-actions">${star}${trailer}${page}</div>
        </header>
        ${data.scores && f.tmdbId && !following ? `<div id="d-scores"></div>` : ""}
        <div class="fd-about">
          ${f.synopsis ? `<p class="fd-syn">${esc(f.synopsis)}</p>` : ""}
          <dl class="fd-facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>
        </div>
        ${nearby && !following ? `<p class="fd-meta">Same title listed at ${venueLinks(nearby.venues)}. Check the edition and times with the cinema.</p>` : ""}
        ${section}
      </div>
    </div>
  </div>
</div>`;
  if (bookable) renderTimes(f);
  renderScores(f);
}

// ---------- review scores (details sheet) ----------

const SCORES_TTL_MS = 30 * 60_000;
// Each source in its own colours, the way a player app shows them.
const SCORE_SOURCES = {
  imdb: { mark: "s-imdb", box: "0 0 24 24", cls: "size-[1.125rem]", name: "IMDb", show: (v) => v.toFixed(1), say: (v) => `${v.toFixed(1)} out of 10` },
  tomatoes: { mark: "s-tomatoes", box: "0 0 24 24", cls: "size-[1.125rem]", name: "Rotten Tomatoes critics", show: (v) => `${Math.round(v)}%`, say: (v) => `${Math.round(v)}%` },
  popcorn: { mark: "s-popcorn", box: "0 0 24 24", cls: "size-[1.125rem]", name: "Rotten Tomatoes audience", show: (v) => `${Math.round(v)}%`, say: (v) => `${Math.round(v)}%` },
  letterboxd: { mark: "s-letterboxd", box: "0 0 24 9", cls: "h-[0.6875rem] w-auto", name: "Letterboxd", show: (v) => v.toFixed(1), say: (v) => `${v.toFixed(1)} out of 5` },
};

async function loadScores(f) {
  const hit = state.scores.get(f.key);
  if (hit && (hit.loading || Date.now() - hit.at < SCORES_TTL_MS)) return;
  state.scores.set(f.key, { ...hit, loading: true });
  let ratings = hit?.ratings ?? [];
  let ok = false;
  try {
    const r = await fetch(`/api/ratings?key=${encodeURIComponent(f.key)}`, { cache: "no-store" });
    if (r.ok) {
      ratings = (await r.json()).ratings ?? [];
      ok = true;
    }
  } catch {}
  // A failed lookup is retried after a minute rather than the full half hour.
  state.scores.set(f.key, { ratings, at: ok ? Date.now() : Date.now() - SCORES_TTL_MS + 60_000 });
  if ($("#details").open && state.detailsKey === f.key) renderScores(f, !hit?.ratings); // fade in only the first time
}

function renderScores(f, arriving = false) {
  const el = $("#d-scores");
  if (!el) return;
  const hit = state.scores.get(f.key);
  if (!hit?.ratings) {
    el.innerHTML = `<div class="fd-scores" aria-hidden="true"><span class="fd-sk fd-sk-score"></span><span class="fd-sk fd-sk-score"></span><span class="fd-sk fd-sk-score"></span></div>`;
    if (!hit) loadScores(f);
    return;
  }
  if (!hit.loading && Date.now() - hit.at > SCORES_TTL_MS) loadScores(f); // shows the old scores meanwhile
  const items = ["imdb", "tomatoes", "popcorn", "letterboxd"]
    .map((id) => [SCORE_SOURCES[id], hit.ratings.find((r) => r.id === id)])
    .filter(([, r]) => r);
  el.innerHTML = items.length
    ? `<ul class="fd-scores ${arriving ? "fade-in" : ""}" aria-label="Review scores">${items
        .map(
          ([s, r]) => `<li title="${s.name}">
  <svg class="${s.cls} shrink-0" viewBox="${s.box}" aria-hidden="true"><use href="#${s.mark}"/></svg>
  <span class="fd-score" aria-hidden="true">${s.show(r.value)}</span>
  <span class="sr-only">${s.name} ${s.say(r.value)}</span>
</li>`,
        )
        .join("")}</ul>`
    : "";
}

function openDetails(key) {
  if (state.detailsKey !== key) Object.assign(state, { timesFormat: "all", timesDay: null, screening: null, timesAccess: false });
  state.detailsKey = key;
  state.timesShown = null;
  const cached = state.times.get(key);
  if (cached && !cached.loading && Date.now() - cached.at >= TIMES_TTL_MS) state.times.delete(key);
  renderDetails();
  const dlg = $("#details");
  if (!dlg.open) dlg.showModal();
  $("#d-body").scrollTop = 0;
}

// ---------- showtimes (details sheet) ----------

const TIMES_TTL_MS = 3 * 60_000;
const FORMAT_ORDER = ["Dolby Cinema", "IMAX", "iSense", "Infinity Vision", "Laser", "Standard"];
const londonTime = (iso) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
const londonDay = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "Europe/London" });

// Monochrome format marks: the Dolby and IMAX logos; other formats as a small uppercase tag.
const MARK_SVG = {
  "Dolby Cinema": ["f-dolby", "0 0 1484 378", "h-[0.6875rem]"], // the outer box is always 0 0 w h
  IMAX: ["f-imax", "0 0 979 190", "h-[0.5625rem]"],
};
function formatMark(format) {
  const svg = MARK_SVG[format];
  if (svg) return `<svg class="fd-mark ${svg[2]}" viewBox="${svg[1]}" role="img" aria-label="${esc(format)}"><use href="#${svg[0]}"/></svg>`;
  return `<span class="fd-f">${esc(format)}</span>`;
}

// What a showing offers. Anything every showing has is said once, above the times.
const FEATURES = {
  recliners: ["armchair", "Recliners"],
  wheelchair: ["wheelchair", "Wheelchair access"],
  "audio-described": ["headphones", "Audio described"],
  subtitled: ["captions", "Subtitled"],
  "flashing-lights": ["zap", "Flashing images"],
};
// The "Accessible screenings" chip keeps subtitled, audio-described and relaxed showings.
const accessible = (s) => s.features.includes("subtitled") || s.features.includes("audio-described") || s.kinds.includes("Relaxed");

async function loadTimes(f) {
  const hit = state.times.get(f.key);
  if (hit && (hit.loading || Date.now() - hit.at < TIMES_TTL_MS)) return;
  state.times.set(f.key, { loading: true, at: Date.now() });
  let next;
  try {
    const r = await fetch(`/api/showtimes?key=${encodeURIComponent(f.key)}`, { cache: "no-store" });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
    next = { data: body, at: Date.now() };
  } catch (err) {
    next = { error: err.message, at: 0 };
  }
  state.times.set(f.key, next);
  if ($("#details").open && state.detailsKey === f.key) renderTimes(f);
}

// How a showing is selling, in words. Amber once under 20 seats or 88% sold.
function availability(s) {
  if (Date.parse(s.startsAt) <= Date.now()) return { text: "Started", off: true };
  if (s.soldOut || !s.bookUrl) return { text: "Sold out", off: true };
  const seat = s.seat;
  const pending = !state.seats.get(s.id) || state.seats.get(s.id).loading;
  if (!seat) return { text: pending ? "Checking seats" : "", pending };
  if (seat.available < 20 || seat.pct >= 88) return { text: `${plural(seat.available, "seat")} left`, few: true };
  return { text: seat.pct >= 50 ? "Filling up" : "Plenty of seats" };
}

const SEATS_TTL_MS = 2 * 60_000;
const SEATS_RETRY_MS = 30_000;
const SEAT_BATCH = 12;
async function loadSeats(f, showings) {
  const now = Date.now();
  const ids = showings.filter((s) => s.bookUrl && !s.soldOut)
    .map((s) => s.id)
    .filter((id) => {
      const hit = state.seats.get(id);
      return !hit || (!hit.loading && now - hit.at > SEATS_TTL_MS);
    });
  if (!ids.length) return;
  for (const id of ids) state.seats.set(id, { v: state.seats.get(id)?.v, loading: true, at: now });
  // Small batches in page order, re-rendering after each, so the first times fill in first.
  for (let i = 0; i < ids.length; i += SEAT_BATCH) {
    if (i && $("#details").open && state.detailsKey === f.key) renderTimes(f, { seats: false });
    const batch = ids.slice(i, i + SEAT_BATCH);
    let body;
    try {
      const r = await fetch(`/api/seats?ids=${batch.map(encodeURIComponent).join(",")}`, { cache: "no-store" });
      if (r.ok) body = await r.json();
    } catch {
      // Offline or the server restarting. Use the same retry path as a missing map.
    }
    for (const id of batch) {
      // A failed refresh isn't evidence that a sold-out showing has reopened.
      const v = body?.[id];
      const at = v ? Date.now() : Date.now() - SEATS_TTL_MS + SEATS_RETRY_MS;
      state.seats.set(id, { v: v ?? state.seats.get(id)?.v, at });
    }
  }
  if ($("#details").open && state.detailsKey === f.key) renderTimes(f);
}

// Seat meters grow from empty the first time they appear, then hold still on later renders.
function settleBars() {
  for (const el of $$("#d-times .fd-meter i[data-pct]")) {
    const id = el.closest("[data-showtime]")?.dataset.showtime;
    const scale = `scaleX(${Number(el.dataset.pct) / 100})`;
    if (state.barsShown.has(id)) {
      el.style.transition = "none";
      el.style.transform = scale;
    } else {
      state.barsShown.add(id);
      requestAnimationFrame(() => requestAnimationFrame(() => (el.style.transform = scale)));
    }
  }
}

function showtimeTile(s, day, common) {
  const time = londonTime(s.startsAt);
  const end = s.endsAt ? londonTime(s.endsAt) : "";
  const a = availability(s);
  const tags = [...s.kinds, ...s.features.filter((x) => FEATURES[x] && !common.has(x)).map((x) => FEATURES[x][1])];
  const on = !a.off && state.screening === s.id;
  const cls = ["fd-time", a.few && "low", a.off && "out", on && "on"].filter(Boolean).join(" ");
  const pct = a.text === "Started" ? null : s.soldOut ? 100 : s.seat?.pct;
  const label = [`${time}${end ? `, until ${end}` : ""}`, s.format, a.text, ...tags, s.screen, day].filter(Boolean);
  return `<li><button type="button" class="${cls}" data-showtime="${esc(s.id)}" aria-pressed="${on}" aria-label="${esc(label.join(", "))}"${a.off ? " disabled" : ""}>
  <span class="fd-r1"><span class="fd-s">${time}</span>${formatMark(s.format)}</span>
  ${end ? `<span class="fd-e">until ${end}</span>` : ""}
  <span class="fd-meter${a.pending ? " pending" : ""}" aria-hidden="true">${pct != null ? `<i data-pct="${pct}"></i>` : ""}</span>
  <span class="fd-a">${a.text || "&nbsp;"}</span>
  ${tags.length ? `<span class="fd-tags">${tags.map((t) => `<span>${esc(t)}</span>`).join("")}</span>` : ""}
</button></li>`;
}

function updateBooking(f, selected, fallback = false) {
  const booking = $("#booking");
  if (!booking) return;
  const focus = booking.contains(document.activeElement) && (document.activeElement.hasAttribute("data-calendar") ? "[data-calendar]" : "a");
  const arrow = icon("arrow", "fd-i");
  let title, sub, cta;
  if (selected) {
    title = `${shortDay(state.timesDay)} · ${londonTime(selected.startsAt)} · ${esc(selected.format)}`;
    sub = [selected.endsAt && `Until ${londonTime(selected.endsAt)}`, availability(selected).text, selected.screen && esc(selected.screen), "seats chosen on ODEON"]
      .filter(Boolean)
      .join(" · ");
    cta = `${calendarButton(true)}<a class="fd-btn fd-btn-p" href="${esc(selected.bookUrl)}" target="_blank" rel="noopener">Book at ODEON${arrow}</a>`;
  } else if (fallback) {
    title = "Book on ODEON";
    sub = "Every showing and seat on ODEON’s site";
    cta = `<a class="fd-btn fd-btn-p" href="${esc(f.url)}" target="_blank" rel="noopener">View on ODEON${arrow}</a>`;
  } else {
    title = "Choose a showing";
    sub = "Pick a date and time above";
    cta = `<button type="button" class="fd-btn fd-btn-p" disabled>Book at ODEON${arrow}</button>`;
  }
  booking.innerHTML = `<div class="fd-bk-tx"><span class="fd-bk-t">${title}</span><span class="fd-bk-s">${sub}</span></div>${cta}`;
  if (focus) $(focus, booking)?.focus({ preventScroll: true });
}

function timesFocus() {
  const focused = document.activeElement;
  if (!$("#d-times")?.contains(focused)) return null;
  for (const attr of ["data-showtime", "data-times-format", "data-times-day", "data-times-access", "data-action"]) {
    if (focused.hasAttribute(attr)) return `[${attr}="${CSS.escape(focused.getAttribute(attr))}"]`;
  }
  return null;
}

function renderTimes(f, { seats = true } = {}) {
  const el = $("#d-times");
  if (!el) return;
  const focusSel = timesFocus();
  const hit = state.times.get(f.key);
  if (!hit || hit.loading) {
    updateBooking(f, null, true);
    el.setAttribute("aria-busy", "true");
    el.innerHTML = `<div class="fd-sk fd-sk-days"></div><div class="fd-sk fd-sk-row"></div><div class="fd-times-sk"><span class="fd-sk"></span><span class="fd-sk"></span><span class="fd-sk"></span><span class="fd-sk"></span></div>`;
    if (!hit) loadTimes(f);
    return;
  }
  el.removeAttribute("aria-busy");
  const enter = state.timesShown !== f.key ? "fade-in" : "";
  state.timesShown = f.key;
  if (hit.error || !hit.data.days.length) {
    updateBooking(f, null, true);
    el.innerHTML = hit.error
      ? `<div class="fd-err" role="alert"><p>Couldn’t load times: ${esc(hit.error)}.</p><button type="button" class="fd-btn fd-btn-sm" data-action="retry-times">Try again</button></div>`
      : `<p class="fd-meta">No more showings listed today or later.</p>`;
    return;
  }
  const { days, more } = hit.data;
  const day = days.find((d) => d.date === state.timesDay) ?? days[0];
  state.timesDay = day.date;
  const now = Date.now();
  const today = londonDay(now);
  const tomorrow = londonDay(now + 86_400_000);
  const freshDays = new Set(f.freshDates ?? []);
  const dayName = (d) => (d === today ? "Today" : d === tomorrow ? "Tomorrow" : shortDay(d));
  const dates = `<div class="fd-days" role="tablist" aria-label="Date">${days
    .map((d) => {
      const left = d.showtimes.filter((s) => Date.parse(s.startsAt) > now).length;
      const count = d.date === today ? `${left} left today` : plural(d.showtimes.length, "time");
      const sel = d === day;
      return `<button type="button" role="tab" id="d-day-${esc(d.date)}" class="fd-day" data-times-day="${esc(d.date)}" aria-selected="${sel}" aria-controls="d-times-list" tabindex="${sel ? 0 : -1}">
      <span class="l">${dayName(d.date)}${freshDays.has(d.date) ? `<span class="fd-newdot">New</span>` : ""}</span><span class="n">${count}</span>
    </button>`;
    })
    .join("")}</div>`;

  const every = day.showtimes;
  const common = new Set(Object.keys(FEATURES).filter((x) => every.every((s) => s.features.includes(x))));
  const formats = [...new Set(every.map((s) => s.format))].sort((a, b) => FORMAT_ORDER.indexOf(a) - FORMAT_ORDER.indexOf(b));
  if (!formats.includes(state.timesFormat)) state.timesFormat = "all";
  const pick = state.timesFormat;
  const anyAccess = days.some((d) => d.showtimes.some(accessible));
  if (!anyAccess) state.timesAccess = false;
  const showings = every
    .filter((s) => (pick === "all" || s.format === pick) && (!state.timesAccess || accessible(s)))
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const visible = showings.map((s) => withAvailability(s, state.seats.get(s.id)?.v));
  const selected = visible.find((s) => s.id === state.screening && !availability(s).off);
  if (!selected) state.screening = null;
  updateBooking(f, selected, !visible.some((s) => !availability(s).off) && !state.timesAccess && pick === "all");

  // Format filter only when the day plays in more than one format.
  const filter =
    formats.length > 1
      ? `<div class="fd-seg" role="group" aria-label="Format">${["all", ...formats]
          .map((fm) => `<button type="button" data-times-format="${esc(fm)}" aria-pressed="${fm === pick}">${fm === "all" ? "All formats" : esc(fm)}</button>`)
          .join("")}</div>`
      : "";
  const access = anyAccess
    ? `<button type="button" class="fd-chip" data-times-access="toggle" aria-pressed="${!!state.timesAccess}">${icon("captions", "fd-i")}Accessible screenings</button>`
    : "";
  const always = common.size
    ? `<p class="fd-every"><span>Every showing:</span>${[...common]
        .map((x) => `<span>${icon(FEATURES[x][0], "fd-i")}${FEATURES[x][1]}</span>`)
        .join("")}</p>`
    : "";
  const oldScroll = $(".fd-days", el)?.scrollLeft ?? 0;
  el.innerHTML = `${dates}<div class="${enter}">
    <div class="fd-filters">${filter}${access}<span class="fd-meta">${plural(showings.length, "showing")}</span></div>
    ${always}
    <div id="d-times-list" role="tabpanel" aria-labelledby="d-day-${esc(day.date)}">
      ${visible.length
        ? `<ul class="fd-times">${visible.map((s) => showtimeTile(s, longDay(day.date), common)).join("")}</ul>`
        : `<p class="fd-meta">${state.timesAccess ? "No accessible screenings this day. Try another date." : "No showings in this format this day."}</p>`}
    </div>
    <p class="fd-label fd-note">The bar shows how full a screening is. Subtitled, audio-described and relaxed showings count as accessible.</p>
    ${more ? `<a class="fd-link" href="${esc(f.url)}" target="_blank" rel="noopener">Later dates on ODEON${icon("arrow", "fd-i")}</a>` : ""}
  </div>`;
  const strip = $(".fd-days", el);
  strip.scrollLeft = oldScroll;
  const active = $('[aria-selected="true"]', strip);
  if (active.offsetLeft < strip.scrollLeft || active.offsetLeft + active.offsetWidth > strip.scrollLeft + strip.clientWidth) {
    strip.scrollLeft = active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
  }
  settleBars();
  if (focusSel) $(`#d-times ${focusSel}`)?.focus({ preventScroll: true });
  if (seats) loadSeats(f, showings);
}

// The film page's own controls. Day, format and showtime clicks go through the document handler.
$("#details").addEventListener("click", (e) => {
  const t = e.target.closest("[data-times-access]");
  if (!t || !state.detailsKey) return;
  state.timesAccess = !state.timesAccess;
  state.screening = null;
  renderTimes(film(state.detailsKey));
});
// Date tabs: arrow keys, Home and End move between days, as tabs do.
$("#details").addEventListener("keydown", (e) => {
  const tab = e.target.closest?.("[data-times-day]");
  if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  const tabs = $$("#d-times [data-times-day]");
  const i = tabs.indexOf(tab);
  const next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[e.key];
  if (next < 0 || next >= tabs.length || next === i) return;
  e.preventDefault();
  state.timesDay = tabs[next].dataset.timesDay;
  renderTimes(film(state.detailsKey));
  $(`#d-times [data-times-day="${CSS.escape(state.timesDay)}"]`)?.focus();
});

// ---------- settings sheet ----------

function renderSettings() {
  const d = state.data;
  if (!d) return;
  $("#s-alertAll").checked = d.alertAll;
  $("#uk-alert-setting").hidden = !d.discovery;
  $("#s-ukAlerts").checked = d.ukAlerts !== false;
  $("#s-showEvents").checked = d.showEvents;
  const rere = { on: "On (TMDB)", degraded: "TMDB isn't answering; retrying next check", off: "Off (no TMDB_API_KEY set)" }[d.reReleases];
  const rows = [
    ["Last check", d.checkedAt ? clock(d.checkedAt) : "Not yet"],
    ["Next check", d.nextCheckAt ? clock(d.nextCheckAt) : "Soon"],
    ["Re-releases", rere],
    d.scheduleStatus && ["Distributor schedule", { current: "Current", stale: "Using cached dates", unavailable: "Temporarily unavailable" }[d.scheduleStatus]],
    d.lastError && ["Problem", `<span class="text-error">${esc(d.lastError)}</span>`],
  ].filter(Boolean);
  $("#s-status").innerHTML = rows
    .map(([k, v]) => `<dt class="text-base-content/70">${k}</dt><dd class="min-w-0 break-words tabular-nums">${v}</dd>`)
    .join("");
}

async function saveSetting(name, value, input) {
  const before = state.data[name];
  state.data[name] = value;
  if (name === "showEvents") keepPlace(renderTimeline);
  try {
    await post("/api/settings", { [name]: value });
  } catch (err) {
    state.data[name] = before;
    input.checked = before;
    if (name === "showEvents") keepPlace(renderTimeline);
    toast(`Couldn't save that: ${esc(err.message)}`, "error");
  }
}

// ---------- toasts ----------

const TONES = { "": "alert bg-neutral text-neutral-content border-0", error: "alert alert-error" };
function toast(html, tone = "", ms = 3500) {
  const el = document.createElement("div");
  el.className = `${TONES[tone]} text-sm shadow-lg transition-opacity duration-200`;
  el.innerHTML = `<span>${html}</span>`;
  const box = $("#toasts");
  while (box.children.length >= 2) box.firstElementChild.remove();
  box.append(el);
  // Re-showing moves the popover to the top of the stack, above any open dialog.
  if (box.matches(":popover-open")) box.hidePopover();
  box.showPopover();
  setTimeout(() => {
    el.classList.add("opacity-0");
    setTimeout(() => {
      el.remove();
      if (!box.children.length && box.matches(":popover-open")) box.hidePopover();
    }, 220);
  }, ms);
}

// ---------- starring ----------

async function setWatched(key, watched, trigger) {
  const f = film(key);
  if (!f || state.saving.has(key)) return;
  const undo = trigger.closest("#toasts .alert");
  const fromFavourites = trigger.closest("[data-fav-page]");
  state.saving.add(key);
  if (f.status === "following") {
    trigger.disabled = true;
    try {
      await post("/api/watch", { key, watched });
      if (watched) toast("Following this film. We'll check for UK dates and local tickets.");
      await load();
    } catch (err) {
      toast(`Couldn't save the star: ${esc(err.message)}`, "error", 5000);
    } finally {
      state.saving.delete(key);
      trigger.disabled = false;
    }
    return;
  }
  const apply = (on) => {
    f.watched = on;
    for (const b of $$(`[data-star="${CSS.escape(key)}"]`)) {
      b.setAttribute("aria-pressed", String(on));
      if (b.hasAttribute("aria-label")) b.setAttribute("aria-label", `${on ? "Unstar" : "Star"} ${f.title}`);
    }
    keepPlace(() => {
      renderRail();
      if (state.page === "favourites") renderFavourites();
    }, trigger);
    if ($("#details").open && state.detailsKey === key) {
      renderDetails();
      $("#d-body [data-star]")?.focus({ preventScroll: true });
    }
  };
  apply(watched);
  if (watched && !undo) {
    toast(
      f.status === "bookable"
        ? `Already bookable, so there's nothing to wait for. <a class="link font-semibold" href="${esc(f.url)}" target="_blank" rel="noopener">Book now</a>`
        : `Starred. Discord will ping you when it's bookable.`,
      "",
      f.status === "bookable" ? 6000 : 3000,
    );
  }
  try {
    await post("/api/watch", { key, watched });
    if (undo) {
      undo.remove();
      const box = $("#toasts");
      if (!box.children.length && box.matches(":popover-open")) box.hidePopover();
    } else if (fromFavourites && !watched) {
      toast(`Removed ${esc(f.title)} from favourites. <button class="link font-semibold" data-star="${esc(key)}" data-to="on">Undo</button>`, "", 5000);
    }
  } catch (err) {
    apply(!watched);
    toast(`Couldn't save the star: ${esc(err.message)}`, "error", 5000);
  } finally {
    state.saving.delete(key);
  }
}

// ---------- events ----------

function setView(view) {
  $("#listings").dataset.view = view;
  for (const button of $$("#views [data-view]")) {
    button.setAttribute("aria-pressed", String(button.dataset.view === view));
  }
}

// Appearance and browsing choices are per device. Alert settings stay on the server.
const preferences = { theme: "dark", density: "standard", reduce: false, start: "upcoming", view: "grid" };
const systemLight = matchMedia("(prefers-color-scheme: light)");
function applyPreferences() {
  const { theme, density, reduce, view } = preferences;
  const light = theme === "light" || (theme === "system" && systemLight.matches);
  const root = document.documentElement;
  root.dataset.theme = light ? "guide-light" : "guide-dark";
  root.classList.toggle("black", theme === "black");
  root.classList.toggle("reduce", reduce);
  root.dataset.density = density;
  $('meta[name="theme-color"]').content = light ? "#fbfcfe" : theme === "black" ? "#000000" : "#14181c";
  setView(view);
}
function savePreference(key, value) {
  preferences[key] = value;
  try { localStorage.setItem("showtime." + key, String(value)); } catch {}
  applyPreferences();
}
for (const key of Object.keys(preferences)) {
  const input = $("#" + key);
  let value;
  try { value = localStorage.getItem("showtime." + key); } catch {}
  if (input.type === "checkbox") input.checked = preferences[key] = value === "true";
  else {
    if ([...input.options].some((o) => o.value === value)) preferences[key] = value;
    input.value = preferences[key];
  }
  input.addEventListener("change", () => savePreference(key, input.type === "checkbox" ? input.checked : input.value));
}
systemLight.addEventListener("change", applyPreferences);
applyPreferences();
state.period = preferences.start;

$("#export").addEventListener("click", () => {
  const data = favourites().map(({ title, key, tmdbId, originalYear, releaseDate, ukDate }) =>
    ({ title, key, tmdbId, originalYear, releaseDate, ukDate }));
  download(JSON.stringify(data, null, 2), "application/json", `showtime-favourites-${todayIso()}.json`);
});

function download(content, type, filename) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function updateMonthStep() {
  const bar = $("#months");
  const step = $(".month-more");
  const end = bar.scrollLeft + bar.clientWidth >= bar.scrollWidth - 2;
  step.hidden = bar.scrollWidth <= bar.clientWidth + 2;
  step.dataset.step = end ? "-1" : "1";
  step.setAttribute("aria-label", end ? "Earlier months" : "More months");
}
$("#months").addEventListener("scroll", updateMonthStep);
new ResizeObserver(updateMonthStep).observe($("#months"));

function toggleSearch(open) {
  $("#toggle-search").setAttribute("aria-expanded", String(open));
  if (open) $("#q").focus();
}

const pages = ["films", "favourites", "horizon", "settings"];
function pageFromUrl() {
  const hash = location.hash.slice(1);
  return pages.includes(hash) ? hash : "films";
}
state.page = pageFromUrl();
function goPage(page, push = true) {
  if (!pages.includes(page)) return;
  if (push && state.page !== page) history.pushState({}, "", "#" + page);
  state.page = page;
  state.filter = "all";
  state.search = null;
  state.q = $("#q").value = "";
  $("#clear-q").classList.add("hidden");
  toggleSearch(false);
  if (!state.data) return;
  renderFilter();
  renderTimeline();
  window.scrollTo(0, 0);
  $(page === "settings" ? "#settings" : "#listings").focus({ preventScroll: true });
}

window.addEventListener("popstate", (event) => {
  if ($("#details").open) $("#details").close();
  if (pageFromUrl() !== state.page) goPage(pageFromUrl(), false);
  if (event.state?.film && film(event.state.film)) openDetails(event.state.film);
});
if (history.state?.film) history.replaceState({}, "");

function scrollListingsIntoView() {
  const main = $("#listings");
  const top = main.getBoundingClientRect().top + window.scrollY - stickyTop();
  if (window.scrollY > top) window.scrollTo({ top });
}

function selectPeriod(period) {
  if (!period || !state.data) return;
  state.period = period;
  renderTimeline();
  scrollListingsIntoView();
}

function setQuery(q) {
  if (state.page !== "films" && q) {
    history.pushState({}, "", "#films");
    state.page = "films";
    state.filter = "all";
    if (state.data) renderFilter();
    window.scrollTo(0, 0);
  }
  if (state.q !== q) state.search = null;
  state.q = q;
  $("#clear-q").classList.toggle("hidden", !q);

  if (!state.data) return;
  renderTimeline();
  scrollListingsIntoView();
}

document.addEventListener("click", (e) => {
  const t = e.target.closest("button, a");
  if (!t) {
    // A click on the dialog itself is a click on its backdrop.
    if (e.target instanceof HTMLDialogElement) e.target.close();
    return;
  }
  if (t.dataset.star) {
    const on = t.dataset.to ? t.dataset.to === "on" : t.getAttribute("aria-pressed") !== "true";
    return setWatched(t.dataset.star, on, t);
  }
  if (t.hasAttribute("data-calendar")) {
    const f = film(state.detailsKey);
    const showing = state.times.get(f.key)?.data?.days.find((d) => d.date === state.timesDay)
      ?.showtimes.find((s) => s.id === state.screening);
    if (f.status === "bookable" && !showing) return;
    return download(calendarEvent(f, showing, state.data.cinema), "text/calendar", "showtime.ics");
  }
  if (t.dataset.page) return goPage(t.dataset.page);
  if (t.id === "toggle-search") {
    const open = t.getAttribute("aria-expanded") === "true";
    if (open && state.q) setQuery($("#q").value = "");
    return toggleSearch(!open);
  }
  if (t.dataset.open) {
    if (!$("#details").open && film(t.dataset.open)) history.pushState({ film: t.dataset.open }, "");
    return openDetails(t.dataset.open);
  }
  if (t.dataset.explore) return explore(t.dataset.explore);
  if (t.dataset.find) {
    $("#q").value = t.dataset.find;
    setQuery(t.dataset.find);
    toggleSearch(true);
    return explore("search");
  }
  if (t.dataset.jump) {
    const heading = document.getElementById(t.dataset.jump);
    heading.closest("section").scrollIntoView({ block: "start" });
    return heading.focus({ preventScroll: true });
  }
  if (t.hasAttribute("data-close")) return t.closest("dialog").close();
  if (t.dataset.view) {
    $("#view").value = t.dataset.view;
    savePreference("view", t.dataset.view);
    return;
  }
  if (t.dataset.period) return selectPeriod(t.dataset.period);
  if (t.dataset.step) {
    const bar = $("#months");
    return bar.scrollBy({ left: Number(t.dataset.step) * bar.clientWidth * .8 });
  }
  if (t.dataset.filter) {
    state.filter = t.dataset.filter;
    renderFilter();
    renderTimeline();
    return scrollListingsIntoView();
  }
  if (t.dataset.action === "retry") return load();
  if (t.dataset.timesDay || t.dataset.timesFormat || t.dataset.showtime) {
    if (t.dataset.timesDay) state.timesDay = t.dataset.timesDay;
    if (t.dataset.timesFormat) state.timesFormat = t.dataset.timesFormat;
    if (t.dataset.showtime) state.screening = t.dataset.showtime;
    return renderTimes(film(state.detailsKey));
  }
  if (t.dataset.action === "retry-times") {
    state.times.delete(state.detailsKey);
    return renderTimes(film(state.detailsKey));
  }
  if (t.dataset.action === "settings") return goPage("settings");
  if (t.id === "clear-q") {
    $("#q").value = "";
    setQuery("");
    return $("#q").focus();
  }
});

$("#q").addEventListener("input", (e) => setQuery(e.target.value));
$("#q").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && state.filter === "all" && !state.search?.loading) explore("search");
  if (e.key === "Escape" && e.target.value) {
    e.target.value = "";
    setQuery("");
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest("input, textarea, dialog")) return;
  e.preventDefault();
  toggleSearch(true);
});

$("#details").addEventListener("close", () => {
  if (history.state?.film) history.back();
  // Return focus to the row that opened the sheet, even if a refresh replaced it.
  const key = state.detailsKey;
  state.detailsKey = null;
  if (document.activeElement === document.body && key) {
    $(`#timeline [data-open="${CSS.escape(key)}"], #starred [data-open="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  }
});

$("#s-alertAll").addEventListener("change", (e) => saveSetting("alertAll", e.target.checked, e.target));
$("#s-ukAlerts").addEventListener("change", (e) => saveSetting("ukAlerts", e.target.checked, e.target));
$("#s-showEvents").addEventListener("change", (e) => saveSetting("showEvents", e.target.checked, e.target));

$("#test-alert").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.innerHTML = `<span class="loading loading-spinner loading-xs"></span>Sending`;
  try {
    await post("/api/test-alert", {});
    toast("Test sent. Check Discord.");
  } catch (err) {
    toast(esc(err.message), "error", 5000);
  } finally {
    btn.disabled = false;
    btn.textContent = "Send test";
  }
});

// Posters still downloading fade in when they arrive; cached ones show at once.
function settleImages(root) {
  for (const img of $$("img.poster", root)) if (!img.complete) img.classList.add("is-loading");
}
document.addEventListener("load", (e) => e.target.classList?.remove("is-loading"), true);
new MutationObserver((records) => {
  for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1) settleImages(n);
}).observe(document.body, { childList: true, subtree: true });

// A poster that fails to load becomes a plain placeholder of the same size.
document.addEventListener(
  "error",
  (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    img.classList.remove("is-loading");
    if (img.classList.contains("bbfc")) {
      // No symbol for this rating: fall back to the rating as text.
      img.replaceWith(Object.assign(document.createElement("span"), { textContent: img.alt }));
      return;
    }
    if (!img.classList.contains("poster")) {
      img.remove();
      return;
    }
    if (img.dataset.fallback) {
      // ODEON has no poster for this film: try TMDB's before giving up.
      img.src = img.dataset.fallback;
      delete img.dataset.fallback;
      return;
    }
    const cls = img.className.replace(/\b(poster|shrink-0|object-cover)\b/g, "").trim();
    img.insertAdjacentHTML("afterend", posterless(cls, img.dataset.initial ?? "", img.dataset.title));
    img.remove();
  },
  true,
);

// Keep release headings below both sticky rows as the toolbar wraps.
const stickyObserver = new ResizeObserver(() => {
  const style = document.documentElement.style;
  style.setProperty("--header-height", `${$("#searchbar").offsetHeight}px`);
  style.setProperty("--sticky-top", `${stickyTop()}px`);
});
stickyObserver.observe($("#searchbar"));
stickyObserver.observe($("#browse"));

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && Date.now() - state.fetchedAt > 30_000) load();
});

load();
