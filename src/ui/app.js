// Showtime watchlist page. Talks to /api/*, renders the listings guide.
// No framework: the page is small and the CSP allows only same-origin scripts.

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
  nowOpen: null, // "Showing now" disclosure; null follows the filter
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
const month = (f) => Number(f.releaseDate.slice(5, 7));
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

const film = (key) => state.data?.films.find((f) => f.key === key);

// ---------- scroll and focus preservation ----------

const stickyTop = () => $("#searchbar").getBoundingClientRect().bottom;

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
const big = (cls) => cls.includes("w-[100px]");

// No poster (or a broken one): the title's initial set like a date numeral.
function posterless(cls, letter) {
  return `<span class="poster grid shrink-0 place-items-center ${cls}" aria-hidden="true"><span class="guide-date text-base-content/40 ${big(cls) ? "text-5xl" : "text-xl"}">${esc(letter)}</span></span>`;
}

function poster(f, cls) {
  const fallback = f.tmdbPoster && `https://image.tmdb.org/t/p/w342${f.tmdbPoster}`;
  const src = f.poster || fallback;
  if (!src) return posterless(cls, initial(f));
  const backup = f.poster && fallback ? ` data-fallback="${esc(fallback)}"` : "";
  return `<img class="poster shrink-0 object-cover ${cls}" src="${esc(src)}" alt="" loading="lazy" decoding="async" data-initial="${esc(initial(f))}"${backup}>`;
}

function reTag(f, cls) {
  if (!f.reRelease) return "";
  return `<span class="release-label block text-sm font-semibold ${cls}" data-m="${month(f)}">Re-release${f.originalYear ? ` · ${f.originalYear}` : ""}</span>`;
}

function starButton(f, cls = "") {
  const on = f.watched;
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
    const restore = timesFocus() ?? (document.activeElement.closest("#booking") ? "#booking a" : null);
    renderDetails();
    if (inSheet) ((restore && $(restore)) ?? $("#d-body [data-star]") ?? $("#d-body [data-close]"))?.focus({ preventScroll: true });
  }
  renderSettings();
}

function renderStatus() {
  const d = state.data;
  if (!d) return;
  $("#cinema").textContent = d.cinema.replace(/^ODEON\s+/i, "");
  $("#starred-checked").textContent = d.checkedAt ? `Checked ${clock(d.checkedAt)}` : "";
  $("#rail-status").textContent = d.checkedAt
    ? `Checked ${clock(d.checkedAt)}${d.nextCheckAt ? ` · next ${clock(d.nextCheckAt)}` : ""}`
    : "";
  const problem = state.loadError
    ? `${state.loadError}. Showing listings from ${clock(d.checkedAt)}; retrying.`
    : d.lastError
      ? `Checks are failing, so alerts are paused. Listings are from ${clock(d.checkedAt)}.`
      : "";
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

function railStatus(f) {
  if (f.status === "bookable") {
    const from = f.firstDate && f.firstDate > todayIso() ? ` · from ${shortDay(f.firstDate)}` : "";
    return `<span class="font-semibold text-success">Bookable</span>${from}${fresh(f) ? ` · ${fresh(f)}` : ""}`;
  }
  return f.releaseDate > todayIso() ? `Waiting · releases ${shortDay(f.releaseDate)}` : "Waiting for screenings";
}

function renderRail() {
  const starred = state.data.films
    .filter((f) => f.watched)
    .sort(
      (a, b) =>
        (a.status === "bookable" ? 0 : 1) - (b.status === "bookable" ? 0 : 1) ||
        a.releaseDate.localeCompare(b.releaseDate) ||
        a.title.localeCompare(b.title),
    );
  $("#starred-count").textContent = starred.length ? String(starred.length) : "";
  const expand = $("#expand-stars");
  expand.classList.toggle("hidden", starred.length <= 2);
  const expanded = expand.getAttribute("aria-expanded") === "true";
  expand.textContent = expanded ? "Show less" : "Show all";
  $("#starred").innerHTML = starred.length
    ? starred.slice(0, expanded ? starred.length : 2)
        .map(
          (f) => `<li class="flex min-w-0 items-center gap-1 rounded-box bg-base-200 p-2 sm:p-3">
  <button type="button" class="film-row -ml-1.5 flex min-w-0 flex-1 items-center gap-3 rounded-box p-1.5 text-left transition-colors duration-150 hover:bg-base-200" data-open="${esc(f.key)}">
    ${poster(f, "h-[66px] w-11 rounded-field sm:h-[96px] sm:w-16")}
    <span class="min-w-0">
      <span class="clamp-2 font-semibold leading-snug sm:text-lg">${titleHtml(f)}</span>
      <span class="mt-0.5 block text-sm text-base-content/70">${railStatus(f)}</span>
    </span>
  </button>
  ${f.status === "bookable" ? `<a class="btn btn-sm btn-success shrink-0" href="${esc(f.url)}" target="_blank" rel="noopener" aria-label="Book ${esc(f.title)} on ODEON">Book</a>` : ""}
  ${starButton(f)}
</li>`,
        )
        .join("")
    : `<li class="col-span-full rounded-box border border-dashed border-base-300 px-4 py-3.5 text-sm text-base-content/70">Star a film and Discord will ping you the moment its screenings go on sale.</li>`;
}

// Returns {upcoming, still}: films opening this month or later, and older films still showing here.
function listed() {
  const { films, showEvents } = state.data;
  const rere = state.filter === "rere";
  const q = norm(state.q);
  if (q) {
    const words = q.split(" ");
    return { upcoming: films.filter((f) => words.every((w) => f._n.includes(w)) && (!rere || f.reRelease)), still: [] };
  }
  const monthStart = `${todayIso().slice(0, 7)}-01`;
  const shown = films.filter((f) => (!f.event || showEvents) && (!rere || f.reRelease));
  return {
    upcoming: shown.filter((f) => f.releaseDate.slice(0, 10) >= monthStart),
    still: shown.filter((f) => f.releaseDate.slice(0, 10) < monthStart && f.status === "bookable"),
  };
}

function filmRow(f, quiet = false) {
  const day = f.releaseDate.slice(0, 10);
  const date = day === todayIso() ? "Today" : shortDay(day);
  const extra = [
    f.event && "Event",
    f.status === "bookable" && !quiet && `<span class="font-semibold text-success">Bookable</span>`,
    fresh(f),
  ];
  return `<li class="film-entry">
  <button type="button" class="film-row listing-row" data-open="${esc(f.key)}">
    ${poster(f, "rounded-field")}
    <span class="min-w-0">
      <time datetime="${esc(day)}" class="release-date">${date}</time>
      <span class="clamp-2 text-lg font-semibold leading-tight">${titleHtml(f)}</span>
      <span class="film-meta mt-1 block text-sm">${meta(f, 16, extra)}</span>
      ${reTag(f, "mt-1")}
    </span>
  </button>
  ${starButton(f)}
</li>`;
}

const BAND = "flex min-h-12 items-center justify-between gap-2";

function renderTimeline() {
  const el = $("#timeline");
  el.removeAttribute("aria-busy");
  const { upcoming, still } = listed();
  const searching = Boolean(norm(state.q));
  $("#rail").hidden = searching || state.filter === "rere";

  if (!upcoming.length && !still.length) {
    $("#months").replaceChildren();
    const msg = searching
      ? `Nothing here matches “${esc(state.q.trim())}”. ODEON may not have listed it yet.`
      : state.filter === "rere"
        ? "No re-releases announced right now. They usually appear a few weeks before they open."
        : "Nothing announced yet. ODEON adds films a few weeks to months ahead.";
    el.innerHTML = `<p class="py-10 text-center text-base-content/70">${msg}</p>`;
    return;
  }

  const today = todayIso();
  const thisYear = today.slice(0, 4);
  const months = new Map();
  for (const f of upcoming) {
    const ym = f.releaseDate.slice(0, 7);
    if (!months.has(ym)) months.set(ym, []);
    months.get(ym).push(f);
  }
  const monthTitle = (ym) => fmt(`${ym}-01`, { month: "long" }) + (ym.startsWith(thisYear) ? "" : ` ${ym.slice(0, 4)}`);
  const monthLinks = months.size > 1
    ? [...months.keys()].map((ym) => `<button type="button" class="btn btn-ghost btn-sm shrink-0" data-month="${esc(ym)}">${monthTitle(ym)}</button>`).join("")
    : "";
  // Keep keyboard focus on month shortcuts across background refreshes.
  if ($("#months").innerHTML !== monthLinks) $("#months").innerHTML = monthLinks;

  // Older films still on screen: collapsed by default, open when hunting re-releases.
  const nowOpen = state.nowOpen ?? state.filter === "rere";
  const rereStill = state.filter === "rere" ? [] : still.filter((f) => f.reRelease);
  const rereNow = rereStill.length;
  const rereMonth = rereNow ? month(rereStill.at(-1)) : 0;
  const nowSection = still.length
    ? `<section class="${nowOpen ? "mb-6" : "mb-3"}" aria-labelledby="now-h">
  <h3 id="now-h" class="border-b border-base-300">
    <button type="button" class="${BAND} w-full text-left transition-colors duration-150 hover:bg-base-300" data-action="toggle-now" aria-expanded="${nowOpen}" aria-controls="now-list">
      <span class="guide-band-title text-xl leading-none sm:text-2xl">Showing now</span>
      <span class="flex items-center gap-1.5 text-sm font-semibold tabular-nums">${plural(still.length, "film")}${rereNow ? ` <span data-m="${rereMonth}"><span class="guide-chip ml-1 rounded-sm px-1.5 py-0.5 text-xs">${plural(rereNow, "re-release")}</span></span>` : ""}${icon("chevron", `size-4 transition-transform duration-200 ${nowOpen ? "rotate-180" : ""}`)}</span>
    </button>
  </h3>
  <ol class="catalogue" id="now-list" ${nowOpen ? "" : "hidden"}>${still.map((f) => filmRow(f, true)).join("")}</ol>
</section>`
    : "";

  el.innerHTML =
    nowSection +
    [...months]
      .map(([ym, list]) => {
        return `<section class="mb-6 scroll-mt-[var(--sticky-top)]" data-m="${Number(ym.slice(5, 7))}" aria-labelledby="m-${ym}">
  <h3 id="m-${ym}" tabindex="-1" class="guide-band ${BAND}">
    <span class="guide-band-title text-2xl leading-none">${monthTitle(ym)}</span>
    <span class="text-sm font-semibold tabular-nums">${plural(list.length, "film")}</span>
  </h3>
  <ol class="catalogue">${list.map((f) => filmRow(f)).join("")}</ol>
</section>`;
      })
      .join("");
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
  if (f.status === "bookable") {
    const range =
      f.firstDate && f.lastDate && f.firstDate !== f.lastDate
        ? `Screenings ${dayMonth(f.firstDate)} – ${dayMonth(f.lastDate)}`
        : f.firstDate
          ? `Screening ${longDay(f.firstDate)}`
          : "";
    return `<span class="font-semibold text-success">Bookable</span>${range ? ` · ${range}` : ""}`;
  }
  return f.releaseDate.slice(0, 10) > todayIso()
    ? `Opens ${longDay(f.releaseDate)}`
    : `Released ${dayMonth(f.releaseDate)} · no screenings here yet`;
}

function renderDetails() {
  const f = film(state.detailsKey);
  if (!f) return $("#details").close();
  const links = [
    f.trailer && `<a class="link link-hover inline-flex items-center gap-1.5" href="${esc(f.trailer)}" target="_blank" rel="noopener">${icon("play", "size-3.5")}Trailer</a>`,
    f.status !== "bookable" &&
      `<a class="link link-hover inline-flex items-center gap-1" href="${esc(f.url)}" target="_blank" rel="noopener">ODEON page${icon("arrow", "size-3.5")}</a>`,
  ].filter(Boolean);

  let actions;
  if (f.status === "bookable") {
    actions = `<div id="booking" class="min-w-0 flex-1"></div>
      <button type="button" class="star-btn btn btn-ghost" data-star="${esc(f.key)}" aria-pressed="${f.watched}">${icon("star", "size-4")}${f.watched ? "Starred" : "Star"}</button>`;
  } else if (f.watched) {
    actions = `<p class="flex flex-1 items-center gap-2 text-sm font-semibold">${icon("star", "size-4 shrink-0 fill-current")}Starred · Discord will ping you</p>
      <button type="button" class="btn btn-ghost" data-star="${esc(f.key)}" data-to="off">Unstar</button>`;
  } else {
    actions = `<button type="button" class="star-btn btn btn-primary flex-1" data-star="${esc(f.key)}" aria-pressed="false">${icon("star", "size-4")}Star and alert me</button>`;
  }

  const expanded = $("#details").open && $("#about-film")?.open;
  $("#d-body").innerHTML = `<div class="film-hero">
  ${poster(f, "film-art")}
  <div class="relative">
    <p class="mb-1 text-xs font-semibold tracking-widest uppercase">${esc(state.data.cinema)}</p>
    <h2 id="d-title" class="text-3xl font-bold leading-tight text-balance">${titleHtml(f)}</h2>
    <p class="mt-2 text-sm">${meta(f, 20, [f.event && "Event"])}</p>
    <p class="mt-2 text-sm">${detailsStatus(f)}</p>
    ${reTag(f, "mt-2")}
  </div>
  <button type="button" class="btn btn-circle absolute right-3 top-3 border-0 bg-black/70 text-white" data-close aria-label="Close">${icon("x", "size-5")}</button>
</div>
${f.synopsis ? `<details id="about-film" class="border-b border-base-300 px-5 py-3" ${expanded ? "open" : ""}>
  <summary class="cursor-pointer font-semibold">About the film</summary>
  <p class="mt-2 text-[0.9375rem] leading-relaxed text-base-content/85">${esc(f.synopsis)}</p>
</details>` : ""}
${state.data.scores && f.tmdbId ? `<div id="d-scores" class="px-5"></div>` : ""}
<div class="flex flex-wrap gap-x-5 gap-y-1 px-5 pt-3 text-sm empty:hidden">${links.join("")}</div>
${f.status === "bookable" ? `<section id="d-times" class="px-5 pt-5" aria-labelledby="d-times-h"></section>` : ""}
<div class="sticky bottom-0 z-10 mt-5 flex items-center gap-2 border-t border-base-300 bg-base-100 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">${actions}</div>`;
  if (f.status === "bookable") renderTimes(f);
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
    el.innerHTML = `<div class="flex gap-5 pt-4" aria-hidden="true"><div class="skeleton h-[1.125rem] w-14"></div><div class="skeleton h-[1.125rem] w-14"></div><div class="skeleton h-[1.125rem] w-14"></div></div>`;
    if (!hit) loadScores(f);
    return;
  }
  if (!hit.loading && Date.now() - hit.at > SCORES_TTL_MS) loadScores(f); // shows the old scores meanwhile
  const items = ["imdb", "tomatoes", "popcorn", "letterboxd"]
    .map((id) => [SCORE_SOURCES[id], hit.ratings.find((r) => r.id === id)])
    .filter(([, r]) => r);
  el.innerHTML = items.length
    ? `<ul class="flex flex-wrap items-center gap-x-5 gap-y-2 pt-4 ${arriving ? "fade-in" : ""}" aria-label="Review scores">${items
        .map(
          ([s, r]) => `<li class="flex items-center gap-1.5" title="${s.name}">
  <svg class="${s.cls} shrink-0" viewBox="${s.box}" aria-hidden="true"><use href="#${s.mark}"/></svg>
  <span class="text-[0.9375rem] font-semibold tabular-nums" aria-hidden="true">${s.show(r.value)}</span>
  <span class="sr-only">${s.name} ${s.say(r.value)}</span>
</li>`,
        )
        .join("")}</ul>`
    : "";
}

function openDetails(key) {
  if (state.detailsKey !== key) Object.assign(state, { timesFormat: "all", timesDay: null, screening: null });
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

// Monochrome format marks: the Dolby and IMAX logos; ODEON's own formats set the way ODEON writes them.
const MARK_SVG = {
  "Dolby Cinema": ["f-dolby", "0 0 1484 378", "h-[0.6875rem]"], // the outer box is always 0 0 w h
  IMAX: ["f-imax", "0 0 979 190", "h-[0.5625rem]"],
};
function formatMark(format) {
  const svg = MARK_SVG[format];
  if (svg) return `<svg class="${svg[2]} w-auto shrink-0 fill-current" viewBox="${svg[1]}" role="img" aria-label="${esc(format)}"><use href="#${svg[0]}"/></svg>`;
  if (format === "Standard") return `<span class="text-xs">Standard</span>`;
  return `<span class="fmt${format === "iSense" ? "" : " fmt-caps"}">${esc(format)}</span>`;
}

// What a showing offers. Anything every showing has is said once, above the days.
const FEATURES = {
  recliners: ["armchair", "Recliners"],
  wheelchair: ["wheelchair", "Wheelchair access"],
  "audio-described": ["headphones", "Audio description"],
  subtitled: ["captions", "Subtitles"],
  "flashing-lights": ["zap", "Flashing images"],
};
const featureIcon = (id) => `<span class="inline-flex" title="${FEATURES[id][1]}">${icon(FEATURES[id][0], "size-3.5")}</span>`;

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

function seatInfo(id) {
  const hit = state.seats.get(id);
  if (!hit?.v || !hit.v.total) return null;
  const { available, total } = hit.v;
  return { available, pct: Math.round(((total - available) / total) * 100) };
}

// How full a showing is: a 3px bar, ink below 70%, amber from 70% and red from 90%,
// with the seats left spelled out in ink once it's getting tight.
function seatLine(s, seat, icons, pending) {
  const extras = icons ? `<span class="flex gap-1 text-base-content/60">${icons}</span>` : "";
  if (s.soldOut) return `<span class="mt-1.5 flex items-center gap-1.5 text-[0.6875rem] font-semibold leading-none">Sold out${extras}</span>`;
  const tone = !seat ? "" : seat.pct >= 90 ? "seat-error" : seat.pct >= 70 ? "seat-warning" : "";
  const left =
    seat && seat.pct >= 70
      ? `<span class="text-[0.6875rem] font-semibold leading-none tabular-nums">${seat.available ? `${seat.available} left` : "Full"}</span>`
      : "";
  const bar = seat
    ? `<span class="seat-bar ${tone}" aria-hidden="true"><span class="seat-fill" data-pct="${seat.pct}"></span></span>`
    : pending
      ? `<span class="seat-bar" aria-hidden="true"></span>`
      : `<span class="flex-1"></span>`; // ODEON didn't say how full it is
  return `<span class="mt-1.5 flex h-3 items-center gap-1.5">${bar}${left}${extras}</span>`;
}

const SEATS_TTL_MS = 2 * 60_000;
const SEATS_RETRY_MS = 30_000;
const SEAT_BATCH = 12;
async function loadSeats(f) {
  const now = Date.now();
  const ids = $$("#d-times [data-showtime]")
    .map((el) => el.dataset.showtime)
    .filter((id) => {
      const hit = state.seats.get(id);
      return !hit || (!hit.loading && now - hit.at > SEATS_TTL_MS);
    });
  if (!ids.length) return;
  for (const id of ids) state.seats.set(id, { loading: true, at: now });
  // Small batches in page order, re-rendering after each, so the first day fills in first.
  for (let i = 0; i < ids.length; i += SEAT_BATCH) {
    if (i && $("#details").open && state.detailsKey === f.key) renderTimes(f, { seats: false });
    const batch = ids.slice(i, i + SEAT_BATCH);
    try {
      const r = await fetch(`/api/seats?ids=${batch.map(encodeURIComponent).join(",")}`, { cache: "no-store" });
      const body = r.ok ? await r.json() : {};
      for (const id of batch) state.seats.set(id, { v: body[id] ?? null, at: Date.now() });
    } catch {
      // Offline or the server restarting: try again in half a minute, not on every render.
      for (const id of batch) state.seats.set(id, { v: null, at: Date.now() - SEATS_TTL_MS + SEATS_RETRY_MS });
    }
  }
  if ($("#details").open && state.detailsKey === f.key) renderTimes(f);
}

// Bars grow from empty the first time they appear, then hold still on later renders.
function settleBars() {
  for (const el of $$("#d-times .seat-fill")) {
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

function showtimeChip(s, day, common) {
  const time = londonTime(s.startsAt);
  const end = s.endsAt ? londonTime(s.endsAt) : "";
  const seat = s.soldOut ? null : seatInfo(s.id);
  const own = s.features.filter((x) => FEATURES[x] && !common.has(x));
  const inner = `<span class="flex flex-wrap items-baseline gap-x-1 tabular-nums">
    <span class="font-bold ${s.soldOut ? "line-through" : ""}">${time}</span>
    ${end ? `<span class="text-xs text-base-content/70">– ${end}</span>` : ""}
  </span>
  <span class="flex flex-wrap items-center gap-1.5">${formatMark(s.format)}
    ${s.kinds.map((k) => `<span class="text-xs">${esc(k)}</span>`).join("")}
  </span>
  <span>${seatLine(s, seat, own.map(featureIcon).join(""), !state.seats.get(s.id) || state.seats.get(s.id).loading)}</span>`;
  if (s.soldOut || !s.bookUrl) return `<li class="st-chip st-chip-off">${inner}</li>`;
  const label = [
    `${time}${end ? `, ends about ${end}` : ""}`,
    s.format, ...s.kinds, ...own.map((x) => FEATURES[x][1]), day,
    seat && `${seat.pct}% full, ${plural(seat.available, "seat")} left`,
  ].filter(Boolean);
  return `<li><button type="button" class="st-chip" data-showtime="${esc(s.id)}" aria-pressed="${state.screening === s.id}" aria-label="${esc(label.join(", "))}">${inner}</button></li>`;
}

function updateBooking(f, selected, fallback = false) {
  const booking = $("#booking");
  if (!booking) return;
  if (!selected && !fallback) {
    booking.innerHTML = `<button class="btn w-full" disabled>Choose a showing</button>`;
    return;
  }
  const label = selected ? `Book ${shortDay(state.timesDay)} · ${londonTime(selected.startsAt)}` : "View on ODEON";
  const focused = booking.contains(document.activeElement);
  booking.innerHTML = `<a class="btn btn-success w-full" href="${esc(selected?.bookUrl ?? f.url)}" target="_blank" rel="noopener">${label}${icon("arrow", "size-4")}</a>`;
  if (focused) $("a", booking).focus({ preventScroll: true });
}

function timesFocus() {
  const focused = document.activeElement;
  if (!$("#d-times")?.contains(focused)) return null;
  for (const attr of ["data-showtime", "data-times-format", "data-times-day", "data-action"]) {
    if (focused.hasAttribute(attr)) return `[${attr}="${CSS.escape(focused.getAttribute(attr))}"]`;
  }
  return null;
}

function renderTimes(f, { seats = true } = {}) {
  const el = $("#d-times");
  if (!el) return;
  const focusSel = timesFocus();
  const hit = state.times.get(f.key);
  const head = `<h3 id="d-times-h" class="text-lg font-bold">Showtimes</h3>`;
  if (!hit || hit.loading) {
    updateBooking(f, null, true);
    el.setAttribute("aria-busy", "true");
    el.innerHTML = `${head}<div class="skeleton mt-3 h-12"></div><div class="skeleton mt-3 h-24"></div>`;
    if (!hit) loadTimes(f);
    return;
  }
  el.removeAttribute("aria-busy");
  const enter = state.timesShown !== f.key ? "fade-in" : "";
  state.timesShown = f.key;
  if (hit.error || !hit.data.days.length) {
    updateBooking(f, null, true);
    el.innerHTML = hit.error
      ? `${head}<p class="mt-2 text-sm">Couldn't load times: ${esc(hit.error)}. <button type="button" class="link" data-action="retry-times">Try again</button></p>`
      : `${head}<p class="mt-2 text-sm">No more showings listed today or later.</p>`;
    return;
  }
  const { days, more } = hit.data;
  const day = days.find((d) => d.date === state.timesDay) ?? days[0];
  state.timesDay = day.date;
  const freshDays = new Set(f.freshDates ?? []);
  const dates = `<div class="screening-days" role="group" aria-label="Screening date">${days.map((d) =>
    `<button type="button" class="seg btn h-auto min-h-12 shrink-0 flex-col gap-1" data-times-day="${esc(d.date)}" aria-pressed="${d === day}">
      ${shortDay(d.date)}${freshDays.has(d.date) ? '<span class="new-tag">New</span>' : ""}
    </button>`
  ).join("")}</div>`;
  const every = day.showtimes;
  const common = new Set(Object.keys(FEATURES).filter((x) => every.every((s) => s.features.includes(x))));
  const formats = [...new Set(every.map((s) => s.format))].sort((a, b) => FORMAT_ORDER.indexOf(a) - FORMAT_ORDER.indexOf(b));
  if (!formats.includes(state.timesFormat)) state.timesFormat = "all";
  const pick = state.timesFormat;
  const visible = every.filter((s) => pick === "all" || s.format === pick)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const selected = visible.find((s) => s.id === state.screening && s.bookUrl && !s.soldOut);
  if (!selected) state.screening = null;
  updateBooking(f, selected, !visible.some((s) => s.bookUrl && !s.soldOut));

  const always = common.size
    ? `<p class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-base-content/70"><span>Every showing:</span>${[...common]
        .map((x) => `<span class="inline-flex items-center gap-1">${icon(FEATURES[x][0], "size-3.5")}${FEATURES[x][1]}</span>`)
        .join("")}</p>`
    : "";
  // Format filter: only when the film plays in more than one format.
  const filter =
    formats.length > 1
      ? `<div class="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Format">${["all", ...formats]
          .map(
            (fm) =>
              `<button type="button" class="seg btn btn-sm" data-times-format="${esc(fm)}" aria-pressed="${fm === pick}">${fm === "all" ? "All formats" : fm === "Standard" ? "Standard" : formatMark(fm)}</button>`,
          )
          .join("")}</div>`
      : "";
  const oldScroll = $(".screening-days", el)?.scrollLeft ?? 0;
  el.innerHTML = `${head}<div class="${enter}">${dates}${filter}
    <ul class="mt-3" aria-label="${longDay(day.date)}">${visible.map((s) => showtimeChip(s, longDay(day.date), common)).join("")}</ul>
    <p class="mt-3 text-xs text-base-content/70">Longer bars mean fuller screenings.</p>
    ${always}
    ${more ? `<a class="link mt-3 inline-block text-sm" href="${esc(f.url)}" target="_blank" rel="noopener">Later dates on ODEON</a>` : ""}
  </div>`;
  const strip = $(".screening-days", el);
  strip.scrollLeft = oldScroll;
  const active = $('[aria-pressed="true"]', strip);
  if (active.offsetLeft < strip.scrollLeft || active.offsetLeft + active.offsetWidth > strip.scrollLeft + strip.clientWidth) {
    strip.scrollLeft = active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
  }
  settleBars();
  if (focusSel) $(`#d-times ${focusSel}`)?.focus({ preventScroll: true });
  if (seats) loadSeats(f);
}

// ---------- settings sheet ----------

function renderSettings() {
  const d = state.data;
  if (!d) return;
  $("#s-alertAll").checked = d.alertAll;
  $("#s-showEvents").checked = d.showEvents;
  const rere = { on: "On (TMDB)", degraded: "TMDB isn't answering; retrying next check", off: "Off (no TMDB_API_KEY set)" }[d.reReleases];
  const rows = [
    ["Last check", d.checkedAt ? clock(d.checkedAt) : "Not yet"],
    ["Next check", d.nextCheckAt ? clock(d.nextCheckAt) : "Soon"],
    ["Re-releases", rere],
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
    toast(`Couldn't save that: ${err.message}`, "error");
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
  state.saving.add(key);
  const apply = (on) => {
    f.watched = on;
    for (const b of $$(`[data-star="${CSS.escape(key)}"]`)) {
      b.setAttribute("aria-pressed", String(on));
      if (b.hasAttribute("aria-label")) b.setAttribute("aria-label", `${on ? "Unstar" : "Star"} ${f.title}`);
    }
    keepPlace(renderRail, trigger);
    if ($("#details").open && state.detailsKey === key) {
      renderDetails();
      $("#d-body [data-star]")?.focus({ preventScroll: true });
    }
  };
  apply(watched);
  if (watched) {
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

// Storage can be disabled. The switch still works for the current page.
const viewKey = "showtime.view";
try {
  if (localStorage.getItem(viewKey) === "grid") setView("grid");
} catch {}

function scrollListingsIntoView() {
  const main = $("#listings");
  const top = main.getBoundingClientRect().top + window.scrollY - $("#searchbar").offsetHeight;
  if (window.scrollY > top) window.scrollTo({ top });
}

function setQuery(q) {
  state.q = q;
  $("#clear-q").classList.toggle("hidden", !q);
  $("#slash-hint").classList.toggle("lg:inline-flex", !q);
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
  if (t.dataset.open) return openDetails(t.dataset.open);
  if (t.hasAttribute("data-close")) return t.closest("dialog").close();
  if (t.id === "expand-stars") {
    t.setAttribute("aria-expanded", String(t.getAttribute("aria-expanded") !== "true"));
    return renderRail();
  }
  if (t.dataset.view) {
    setView(t.dataset.view);
    try {
      localStorage.setItem(viewKey, t.dataset.view);
    } catch {}
    return;
  }
  if (t.dataset.month) {
    const heading = document.getElementById(`m-${t.dataset.month}`);
    heading.focus({ preventScroll: true });
    return heading.closest("section").scrollIntoView();
  }
  if (t.dataset.filter) {
    state.filter = t.dataset.filter;
    state.nowOpen = null;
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
  if (t.dataset.action === "toggle-now") {
    state.nowOpen = t.getAttribute("aria-expanded") !== "true";
    renderTimeline();
    return $('[data-action="toggle-now"]')?.focus({ preventScroll: true });
  }
  if (t.dataset.action === "settings" || t.id === "open-settings") {
    renderSettings();
    return $("#settings").showModal();
  }
  if (t.id === "clear-q") {
    $("#q").value = "";
    setQuery("");
    return $("#q").focus();
  }
});

$("#q").addEventListener("input", (e) => setQuery(e.target.value));
$("#q").addEventListener("keydown", (e) => {
  if (e.key === "Escape" && e.target.value) {
    e.target.value = "";
    setQuery("");
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest("input, textarea, dialog")) return;
  e.preventDefault();
  $("#q").focus();
});

$("#details").addEventListener("close", () => {
  // Return focus to the row that opened the sheet, even if a refresh replaced it.
  const key = state.detailsKey;
  state.detailsKey = null;
  if (document.activeElement === document.body && key) {
    $(`#timeline [data-open="${CSS.escape(key)}"], #starred [data-open="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  }
});

$("#s-alertAll").addEventListener("change", (e) => saveSetting("alertAll", e.target.checked, e.target));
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
    if (img.dataset.fallback) {
      // ODEON has no poster for this film: try TMDB's before giving up.
      img.src = img.dataset.fallback;
      delete img.dataset.fallback;
      return;
    }
    const cls = img.className.replace(/\b(poster|shrink-0|object-cover)\b/g, "").trim();
    img.insertAdjacentHTML("afterend", posterless(cls, img.dataset.initial ?? ""));
    img.remove();
  },
  true,
);

// Month bands stick just under the search bar, whatever its height.
new ResizeObserver(([entry]) => {
  document.documentElement.style.setProperty("--sticky-top", `${Math.round(entry.borderBoxSize[0].blockSize)}px`);
}).observe($("#searchbar"));

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && Date.now() - state.fetchedAt > 30_000) load();
});

load();
