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
  timesFormat: "all", // format filter in the open sheet
  timesAllDays: false,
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
const meta = (f) => [f.certificate, runtime(f.runtime)].filter(Boolean).map(esc).join(" · ");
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

const thumbUrl = (f) => f.poster?.replace(/width=\d+/, "width=120");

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

const tmdbUrl = (path, large) => `https://image.tmdb.org/t/p/${large ? "w342" : "w92"}${path}`;

function poster(f, cls) {
  const src = big(cls) ? f.poster : thumbUrl(f);
  return src
    ? `<img class="poster shrink-0 object-cover ${cls}" src="${esc(src)}" alt="" loading="lazy" decoding="async" data-initial="${esc(initial(f))}"${f.tmdbPoster ? ` data-fallback="${esc(tmdbUrl(f.tmdbPoster, big(cls)))}"` : ""}>`
    : f.tmdbPoster
      ? `<img class="poster shrink-0 object-cover ${cls}" src="${esc(tmdbUrl(f.tmdbPoster, big(cls)))}" alt="" loading="lazy" decoding="async" data-initial="${esc(initial(f))}">`
      : posterless(cls, initial(f));
}

function reTag(f, cls = "") {
  if (!f.reRelease) return "";
  return `<span class="block ${cls}" data-m="${month(f)}"><span class="guide-chip inline-block rounded-sm px-1.5 py-0.5 text-xs font-semibold">Back on the big screen${f.originalYear ? ` · ${f.originalYear}` : ""}</span></span>`;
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
    renderDetails();
    if (inSheet) ($("#d-body [data-star]") ?? $("#d-body [data-close]"))?.focus({ preventScroll: true });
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
    return `<span class="font-semibold text-success">Bookable</span>${from}`;
  }
  return f.releaseDate > todayIso() ? `Waiting · opens ${shortDay(f.releaseDate)}` : "Waiting for screenings";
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
  $("#starred").innerHTML = starred.length
    ? starred
        .map(
          (f) => `<li class="flex items-center gap-1 border-b border-base-300 py-1.5 last:border-b-0">
  <button type="button" class="-ml-1.5 flex min-w-0 flex-1 items-center gap-3 rounded-box p-1.5 text-left transition-colors duration-150 hover:bg-base-200" data-open="${esc(f.key)}">
    ${poster(f, "h-[54px] w-9 rounded-sm")}
    <span class="min-w-0">
      <span class="clamp-2 block font-semibold leading-snug">${titleHtml(f)}</span>
      <span class="mt-0.5 block text-sm text-base-content/70">${railStatus(f)}</span>
    </span>
  </button>
  ${f.status === "bookable" ? `<a class="btn btn-sm btn-success shrink-0" href="${esc(f.url)}" target="_blank" rel="noopener" aria-label="Book ${esc(f.title)} on ODEON">Book</a>` : ""}
  ${starButton(f)}
</li>`,
        )
        .join("")
    : `<li class="mt-1 rounded-box border border-dashed border-base-300 px-4 py-3.5 text-sm text-base-content/70">Star a film and Discord will ping you the moment its screenings go on sale.</li>`;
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

function filmRow(f, { quiet = false } = {}) {
  const status = f.status === "bookable" && !quiet ? ` · <span class="font-semibold text-success">Bookable</span>` : "";
  const event = f.event ? ` · Event` : "";
  return `<li class="flex items-center gap-1">
  <button type="button" class="-ml-1.5 flex min-w-0 flex-1 items-center gap-3 rounded-box px-1.5 py-2 text-left transition-colors duration-150 hover:bg-base-200" data-open="${esc(f.key)}">
    ${poster(f, "h-[60px] w-10 rounded-sm")}
    <span class="min-w-0">
      <span class="clamp-2 block font-semibold leading-snug">${titleHtml(f)}</span>
      <span class="mt-0.5 block text-sm text-base-content/70">${meta(f) || "&nbsp;"}${event}${status}</span>
      ${reTag(f, "mt-1.5")}
    </span>
  </button>
  ${starButton(f)}
</li>`;
}

// One gutter row per release date: the condensed numeral, then the films opening that day.
function dayRows(films, { label, quiet = false }) {
  const days = new Map();
  for (const f of films) {
    const day = f.releaseDate.slice(0, 10);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(f);
  }
  const today = todayIso();
  return [...days]
    .map(([day, list]) => {
      const past = day < today;
      return `<li class="grid grid-cols-[3rem_minmax(0,1fr)] border-b border-base-300 sm:grid-cols-[3.5rem_minmax(0,1fr)]">
  <div class="pt-3 ${past ? "text-base-content/60" : ""}">
    <span class="guide-date block text-[1.875rem]">${Number(day.slice(8))}</span>
    <span class="guide-dow mt-1 block ${past ? "" : "text-base-content/70"}">${label(day)}</span>
  </div>
  <ul class="divide-y divide-base-300">${list.map((f) => filmRow(f, { quiet })).join("")}</ul>
</li>`;
    })
    .join("");
}

const BLEED = "-mx-4 sm:-mx-6 lg:mx-0"; // bands run edge to edge on a phone
const BAND = "flex items-baseline justify-between gap-3 px-4 py-2 sm:px-6 lg:rounded-sm lg:px-3";

function renderTimeline() {
  const el = $("#timeline");
  el.removeAttribute("aria-busy");
  const { upcoming, still } = listed();
  const searching = Boolean(norm(state.q));
  $("#rail").classList.toggle("max-lg:hidden", searching);

  if (!upcoming.length && !still.length) {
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
  const weekday = (day) => (day === today ? "Today" : fmt(day, { weekday: "short" }));

  // Older films still on screen: collapsed by default, open when hunting re-releases.
  const nowOpen = state.nowOpen ?? state.filter === "rere";
  const rereStill = state.filter === "rere" ? [] : still.filter((f) => f.reRelease);
  const rereNow = rereStill.length;
  const rereMonth = rereNow ? month(rereStill.at(-1)) : 0;
  const nowSection = still.length
    ? `<section class="${nowOpen ? "mb-6" : "mb-3"}" aria-labelledby="now-h">
  <h3 id="now-h" class="${BLEED}">
    <button type="button" class="${BAND} w-full bg-base-200 text-left transition-colors duration-150 hover:bg-base-300" data-action="toggle-now" aria-expanded="${nowOpen}" aria-controls="now-list">
      <span class="guide-band-title text-lg leading-none">Showing now</span>
      <span class="flex items-center gap-1.5 text-sm font-semibold tabular-nums">${plural(still.length, "film")}${rereNow ? ` <span data-m="${rereMonth}"><span class="guide-chip ml-1 rounded-sm px-1.5 py-0.5 text-xs">${plural(rereNow, "re-release")}</span></span>` : ""}${icon("chevron", `size-4 transition-transform duration-200 ${nowOpen ? "rotate-180" : ""}`)}</span>
    </button>
  </h3>
  <ol id="now-list" ${nowOpen ? "" : "hidden"}>${dayRows(still, { label: (day) => fmt(day, { month: "short" }), quiet: true })}</ol>
</section>`
    : "";

  el.innerHTML =
    nowSection +
    [...months]
      .map(([ym, list]) => {
        const year = ym.slice(0, 4);
        return `<section class="mb-6" data-m="${Number(ym.slice(5, 7))}" aria-labelledby="m-${ym}">
  <h3 id="m-${ym}" class="guide-band ${BLEED} ${BAND}">
    <span class="guide-band-title text-lg leading-none">${fmt(`${ym}-01`, { month: "long" })}${year !== thisYear ? ` ${year}` : ""}</span>
    <span class="text-sm font-semibold tabular-nums">${plural(list.length, "film")}</span>
  </h3>
  <ol>${dayRows(list, { label: searching ? (day) => fmt(day, { month: "short" }) : weekday })}</ol>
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
    actions = `<a class="btn btn-success flex-1" href="${esc(f.url)}" target="_blank" rel="noopener">Book now${icon("arrow", "size-4")}</a>
      <button type="button" class="star-btn btn btn-ghost" data-star="${esc(f.key)}" aria-pressed="${f.watched}">${icon("star", "size-4")}${f.watched ? "Starred" : "Star"}</button>`;
  } else if (f.watched) {
    actions = `<p class="flex flex-1 items-center gap-2 text-sm font-semibold">${icon("star", "size-4 shrink-0 fill-current")}Starred · Discord will ping you</p>
      <button type="button" class="btn btn-ghost" data-star="${esc(f.key)}" data-to="off">Unstar</button>`;
  } else {
    actions = `<button type="button" class="star-btn btn btn-primary flex-1" data-star="${esc(f.key)}" aria-pressed="false">${icon("star", "size-4")}Star and alert me</button>`;
  }

  $("#d-body").innerHTML = `<div class="relative flex gap-4 p-5 pb-4">
  ${poster(f, "h-[150px] w-[100px] rounded-md")}
  <div class="min-w-0 pr-8">
    <h2 id="d-title" class="text-xl font-bold leading-tight text-balance">${titleHtml(f)}</h2>
    <p class="mt-1 text-sm text-base-content/70">${meta(f)}${f.event ? `${meta(f) ? " · " : ""}Event` : ""}</p>
    <p class="mt-2.5 text-sm">${detailsStatus(f)}</p>
    ${reTag(f, "mt-2")}
  </div>
  <button type="button" class="btn btn-ghost btn-sm btn-square absolute right-3 top-3" data-close aria-label="Close">${icon("x", "size-5")}</button>
</div>
${f.synopsis ? `<p class="px-5 text-[0.9375rem] leading-relaxed text-base-content/85 text-pretty">${esc(f.synopsis)}</p>` : ""}
<div class="flex flex-wrap gap-x-5 gap-y-1 px-5 pt-3 text-sm">${links.join("")}</div>
${f.status === "bookable" ? `<section id="d-times" class="px-5 pt-5" aria-labelledby="d-times-h"></section>` : ""}
<div class="sticky bottom-0 mt-5 flex gap-2 border-t border-base-300 bg-base-100 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">${actions}</div>`;
  if (f.status === "bookable") renderTimes(f);
}

function openDetails(key) {
  if (state.detailsKey !== key) Object.assign(state, { timesFormat: "all", timesAllDays: false });
  state.detailsKey = key;
  renderDetails();
  const dlg = $("#details");
  if (!dlg.open) dlg.showModal();
  $("#d-body").scrollTop = 0;
}

// ---------- showtimes (details sheet) ----------

const TIMES_TTL_MS = 3 * 60_000;
const TIMES_DAYS = 3; // days shown before "Show more"
const PREMIUM = new Set(["Dolby Cinema", "iSense", "IMAX", "Infinity Vision"]);
const londonTime = (iso) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });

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

function showtimeChip(s, day) {
  const premium = PREMIUM.has(s.format);
  const label = s.soldOut ? "Sold out" : s.format;
  const extra = s.flags.length ? ` · ${s.flags.map(esc).join(" · ")}` : "";
  const time = londonTime(s.startsAt);
  const inner = `<span class="font-semibold tabular-nums ${s.soldOut ? "line-through" : ""}">${time}</span>
  <span class="text-xs ${premium && !s.soldOut ? "font-semibold" : "text-base-content/70"}">${esc(label)}${extra}</span>`;
  const box = `flex min-w-[4.75rem] flex-col rounded-field border px-2.5 py-1.5 leading-tight ${premium && !s.soldOut ? "border-base-content/40" : "border-base-300"}`;
  // Each time opens that screening's seat picker on ODEON; sold-out ones aren't links.
  return s.soldOut || !s.bookUrl
    ? `<li class="${box} text-base-content/50">${inner}</li>`
    : `<li class="flex"><a class="${box} transition-colors duration-150 hover:border-base-content hover:bg-base-200" href="${esc(s.bookUrl)}" target="_blank" rel="noopener" aria-label="Book ${time}, ${esc(s.format)}${s.flags.length ? `, ${s.flags.map(esc).join(", ")}` : ""}, ${esc(day)}">${inner}</a></li>`;
}

function renderTimes(f) {
  const el = $("#d-times");
  if (!el) return;
  const hit = state.times.get(f.key);
  const head = `<h3 id="d-times-h" class="text-sm font-bold">Times <span class="font-normal text-base-content/60">· tap one to book it on ODEON</span></h3>`;
  if (!hit || hit.loading) {
    el.setAttribute("aria-busy", "true");
    el.innerHTML = `${head}<div class="mt-3 space-y-2" aria-hidden="true"><div class="skeleton h-3 w-20"></div><div class="flex gap-1.5"><div class="skeleton h-11 w-20"></div><div class="skeleton h-11 w-20"></div><div class="skeleton h-11 w-20"></div></div></div>`;
    if (!hit) loadTimes(f);
    return;
  }
  el.removeAttribute("aria-busy");
  if (hit.error) {
    el.innerHTML = `${head}<p class="mt-2 text-sm text-base-content/70">Couldn't load times: ${esc(hit.error)}. <button type="button" class="link font-semibold" data-action="retry-times">Try again</button></p>`;
    return;
  }
  const { more } = hit.data;
  // Format filter: only when the film plays in more than one format.
  const order = ["Dolby Cinema", "IMAX", "iSense", "Infinity Vision", "Laser", "Standard"];
  const formats = [...new Set(hit.data.days.flatMap((d) => d.showtimes.map((s) => s.format)))].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  if (!formats.includes(state.timesFormat)) state.timesFormat = "all";
  const pick = state.timesFormat;
  const all = hit.data.days
    .map((d) => ({ ...d, showtimes: pick === "all" ? d.showtimes : d.showtimes.filter((s) => s.format === pick) }))
    .filter((d) => d.showtimes.length);
  const days = state.timesAllDays ? all : all.slice(0, TIMES_DAYS);
  const filter =
    formats.length > 1
      ? `<div class="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Format">${["all", ...formats]
          .map((fm) => `<button type="button" class="seg btn btn-xs" data-times-format="${esc(fm)}" aria-pressed="${fm === pick}">${fm === "all" ? "All formats" : esc(fm)}</button>`)
          .join("")}</div>`
      : "";
  const hidden = all.length - days.length;
  el.innerHTML = days.length
    ? `${head}${filter}${days
        .map(
          (d) => `<div class="mt-3">
  <p class="guide-dow text-base-content/70">${shortDay(d.date)}</p>
  <ul class="mt-1.5 flex flex-wrap gap-1.5" aria-label="${esc(longDay(d.date))}">${d.showtimes.map((s) => showtimeChip(s, longDay(d.date))).join("")}</ul>
</div>`,
        )
        .join("")}${hidden ? `<button type="button" class="btn btn-sm btn-ghost -ml-3 mt-2" data-action="all-days">Show ${plural(hidden, "more day")}</button>` : ""}${more ? `<p class="mt-3 text-sm"><a class="link link-hover" href="${esc(f.url)}" target="_blank" rel="noopener">Later dates on ODEON</a></p>` : ""}`
    : `${head}<p class="mt-2 text-sm text-base-content/70">No more showings listed today or later.</p>`;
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
  if (t.dataset.filter) {
    state.filter = t.dataset.filter;
    state.nowOpen = null;
    renderFilter();
    renderTimeline();
    return scrollListingsIntoView();
  }
  if (t.dataset.action === "retry") return load();
  if (t.dataset.timesFormat) {
    state.timesFormat = t.dataset.timesFormat;
    renderTimes(film(state.detailsKey));
    return $(`#d-times [data-times-format="${CSS.escape(state.timesFormat)}"]`)?.focus({ preventScroll: true });
  }
  if (t.dataset.action === "all-days") {
    state.timesAllDays = true;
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

// A poster that fails to load becomes a plain placeholder of the same size.
document.addEventListener(
  "error",
  (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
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
