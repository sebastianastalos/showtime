// Showtime watchlist page. Talks to /api/*, renders the listings guide.
// No framework: the page is small and the CSP allows only same-origin scripts.
import { withAvailability } from "./booking.js";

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

const stickyTop = () => $("#searchbar").offsetHeight + $("#browse").offsetHeight;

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
  if (f.status === "following" && f.distribution) return `Scheduled · ${dayMonth(f.distribution.date)}`;
  if (f.status === "following") return f.ukDate ? `UK · ${dayMonth(f.ukDate)}` : "Waiting for ODEON";
  if (f.status === "bookable") {
    const from = f.firstDate && f.firstDate > todayIso() ? ` · ${dayMonth(f.firstDate)}` : "";
    return `<span class="font-semibold text-success">Bookable</span>${from}${fresh(f) ? ` · ${fresh(f)}` : ""}`;
  }
  return f.releaseDate > todayIso() ? `<span class="sr-only">Releases </span>${shortDay(f.releaseDate)}` : "Awaiting times";
}

function renderRail() {
  const starred = [...state.data.films, ...state.data.following]
    .filter((f) => f.watched)
    .sort(
      (a, b) =>
        (a.status === "bookable" ? 0 : 1) - (b.status === "bookable" ? 0 : 1) ||
        (a.releaseDate ?? a.ukDate ?? "z").localeCompare(b.releaseDate ?? b.ukDate ?? "z") ||
        a.title.localeCompare(b.title),
    );
  $("#starred-count").textContent = starred.length ? String(starred.length) : "";
  $("#starred").innerHTML = starred.length
    ? starred
        .map(
          (f) => `<li class="favourite">
  <button type="button" class="film-row" data-open="${esc(f.key)}">
    ${poster(f, "rounded-sm")}
    <span class="min-w-0">
      <span class="clamp-2 font-semibold leading-tight">${titleHtml(f)}</span>
      <span class="mt-1 block text-xs text-base-content/70">${railStatus(f)}</span>
    </span>
  </button>
  ${starButton(f)}
  ${f.status === "bookable" ? `<a class="book-favourite" href="${esc(f.url)}" target="_blank" rel="noopener" aria-label="Book ${esc(f.title)} on ODEON">Book ${icon("arrow","size-3")}</a>` : ""}
</li>`,
        )
        .join("")
    : `<li class="col-span-full rounded-box border border-dashed border-base-300 px-4 py-3.5 text-sm text-base-content/70">Star a film and Discord will ping you the moment its screenings go on sale.</li>`;
}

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
  const picker = $("#period-picker");
  const months = $("#months");
  const options = [...periods].map(([key, films]) => {
    const category = { upcoming: "Upcoming", now: "Showing now", horizon: "On the horizon" }[key];
    const name = category ?? monthTitle(key);
    const label = category ?? monthTitle(key, true);
    return { key, name, label, count: films.length };
  });
  const previous = document.activeElement?.dataset.period;
  const buttons = options.map(({ key, name, label, count }) =>
    `<button type="button" data-period="${esc(key)}" aria-label="${key === "horizon" ? name : name + ", " + plural(count, "film")}" aria-pressed="${key === state.period}">
      ${label}<span>${key === "horizon" ? "UK &amp; returns" : plural(count, "film")}</span>
    </button>`
  ).join("");
  if (months.innerHTML !== buttons) months.innerHTML = buttons;
  const choices = options.map(({ key, label, count }) =>
    `<option value="${esc(key)}">${label}${key === "horizon" ? "" : ` (${count})`}</option>`
  ).join("");
  if (picker.innerHTML !== choices) picker.innerHTML = choices;
  picker.value = state.period;
  $('[data-step="-1"]').disabled = picker.selectedIndex === 0;
  $('[data-step="1"]').disabled = picker.selectedIndex === options.length - 1;
  const current = $('[aria-pressed="true"]', months);
  if (previous && !months.contains(document.activeElement)) {
    ($(`[data-period="${CSS.escape(previous)}"]`, months) ?? current).focus({ preventScroll: true });
  }
  if (current.offsetLeft < months.scrollLeft || current.offsetLeft + current.offsetWidth > months.scrollLeft + months.clientWidth) {
    months.scrollLeft = current.offsetLeft - (months.clientWidth - current.offsetWidth) / 2;
  }
}

function listed() {
  const { films, showEvents } = state.data;
  const today = todayIso();
  const words = norm(state.q).split(" ").filter(Boolean);
  const rere = state.filter === "rere";
  const browsing = !state.q.trim() && !rere;
  $("#rail").hidden = !browsing;
  $("#periods").hidden = !browsing;
  const shown = films.filter((f) => (words.length || !f.event || showEvents) && (!rere || f.reRelease));
  if (state.q.trim()) return words.length ? shown.filter((f) => words.every((word) => f._n.includes(word))) : [];

  const monthStart = today.slice(0, 7) + "-01";
  const calendar = shown.filter((f) => f.releaseDate >= monthStart);
  if (rere) return shown.filter((f) => f.releaseDate >= monthStart || f.status === "bookable");

  const periods = new Map();
  const now = shown.filter((f) => f.releaseDate.slice(0, 10) <= today && f.status === "bookable");
  const upcoming = calendar.filter((f) => f.releaseDate >= today);
  if (now.length) periods.set("now", now);
  if (upcoming.length) periods.set("upcoming", upcoming);
  if (state.data.discovery || state.data.nearby || state.data.following.length || state.data.history?.weekly || state.data.history?.seasonal.length) periods.set("horizon", []);
  for (const [ym, list] of releaseGroups(calendar)) periods.set(ym, list);
  if (!periods.size) {
    $("#periods").hidden = true;
    return [];
  }
  if (!periods.has(state.period)) state.period = periods.has("upcoming") ? "upcoming" : periods.keys().next().value;
  if (state.period === "horizon") $("#rail").hidden = true;
  renderPeriods(periods);
  return periods.get(state.period);
}

function filmRow(f, quiet = false) {
  const day = f.releaseDate?.slice(0, 10);
  const date = day ? (day === todayIso() ? "Today" : shortDay(day)) : discoveryDate(f);
  const extra = [
    f.event && "Event",
    f.status === "bookable" && !quiet && `<span class="font-semibold text-success">Bookable</span>`,
    fresh(f),
    f.status === "following" && (f.distribution ? "Distributor schedule" : f.ukDate ? "UK cinema date" : f.anniversary ? "Possible return" : "Awaiting ODEON"),
  ];
  return `<li class="film-entry">
  <button type="button" class="film-row listing-row" data-open="${esc(f.key)}">
    ${poster(f, "rounded-field")}
    <span class="min-w-0">
      ${day ? `<time datetime="${esc(day)}" class="release-date">${date}</time>` : `<span class="release-date">${esc(date)}</span>`}
      <span class="clamp-2 text-lg font-semibold leading-tight">${titleHtml(f)}</span>
      <span class="film-meta mt-1 block text-sm">${meta(f, 16, extra)}</span>
      ${reTag(f, "mt-1")}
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

function discoverySection(id, title, note, films, colour) {
  if (!films.length) return "";
  return `<section class="discovery-section mb-6" data-m="${colour}" aria-labelledby="${id}">
    <h3 tabindex="-1" id="${id}" class="guide-band flex min-h-12 items-center justify-between gap-2">
      <span class="guide-band-title text-2xl leading-none">${title}</span>
      <span class="text-sm font-semibold tabular-nums">${plural(films.length, "film")}</span>
    </h3>
    <p class="mt-3 text-sm text-base-content/75">${note}</p>
    <ol class="catalogue">${films.map((f) => filmRow(f)).join("")}</ol>
  </section>`;
}

const scheduleLink = '<a class="link" href="https://filmdistributorsassociation.com/release-schedule/all-future-releases/" target="_blank" rel="noopener">Film Distributors’ Association</a>';

// Programme rows are search targets until the edition is identified. Venue
// links stay separate from the film button and always point at the venue.
const programmeFilms = new Map();
const programmeRows = [];
const artwork = new Map();

function programmeCards(rows) {
  return `<ul class="catalogue programme">${rows.map((row) => {
    const index = programmeRows.push(row) - 1;
    const date = row.date ? fmt(row.date, { day: "numeric", month: "short", year: "numeric" }) :
      row.month ? monthTitle(row.month) : "";
    const edition = row.label?.startsWith(row.title) ? row.label.slice(row.title.length).trim().replace(/^\((.*)\)$/, "$1") : "";
    const credit = row.venues ? venueLinks(row.venues) : row.years ? `Shown in ${row.years.join(", ")}` : esc(row.distributor);
    return `<li class="programme-card" data-programme="${index}">
      <div class="programme-art">${posterless("rounded-field", initial(row))}</div>
      <div class="programme-copy">
        ${date ? `<time class="release-date" datetime="${esc(row.date ?? row.month)}">${date}</time>` : ""}
        <button type="button" class="programme-title" data-find="${esc(row.title)}" aria-label="Find ${esc(row.label ?? row.title)} in Showtime">${titleHtml(row)}</button>
        ${edition ? `<span class="programme-edition">${esc(edition)}</span>` : ""}
        ${credit ? `<div class="programme-credit">${credit}</div>` : ""}
      </div>
      <span class="programme-action">${icon("search","size-4")}</span>
    </li>`;
  }).join("")}</ul>`;
}

function applyArtwork(card, row, match) {
  if (!card.isConnected || !match) return;
  if (match.tmdbPoster) $(".programme-art", card).innerHTML = poster({ ...row, tmdbPoster: match.tmdbPoster }, "rounded-field");
  if (!match.tmdbId || !row.date) return;
  const local = state.data.films.find((f) => f.tmdbId === match.tmdbId);
  programmeFilms.set(match.key, { ...match, distribution: row });
  const target = local ?? film(match.key);
  const button = $(".programme-title", card);
  delete button.dataset.find;
  button.dataset.open = target.key;
  button.setAttribute("aria-label", `Details for ${row.label}`);
  $(".programme-action", card).innerHTML = starButton(target);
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
  if (!rows.length) return "";
  return `<section class="discovery-section mb-6" data-m="3" aria-labelledby="scheduled">
    <h3 tabindex="-1" id="scheduled" class="guide-band flex min-h-12 items-center justify-between gap-2">
      <span class="guide-band-title text-2xl leading-none">Scheduled returns</span>
      <span class="text-sm font-semibold">${plural(rows.length, "film")}</span>
    </h3>
    <p class="mt-3 text-sm text-base-content/75">UK and Ireland dates from the ${scheduleLink}. Local screenings are unconfirmed.</p>
    ${programmeCards(rows)}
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
  return `<section class="discovery-section mb-6" data-m="5" aria-labelledby="nearby">
    <h3 tabindex="-1" id="nearby" class="guide-band flex min-h-12 items-center justify-between gap-2">
      <span class="guide-band-title text-2xl leading-none">Elsewhere ${where}</span>
      <span class="text-sm font-semibold">${plural(titles.length, "film")}</span>
    </h3>
    <p class="mt-3 text-sm text-base-content/75">Open a cinema’s listing for times or search for the title at ODEON.</p>
    ${missing.length ? `<p class="mt-2 text-sm">Listings unavailable for ${esc(missing.join(" and "))}.</p>` : ""}
    ${programmeCards(titles.slice(0, 6))}
    ${titles.length > 6 ? `<details id="nearby-more" ${open ? "open" : ""}><summary class="cursor-pointer py-3 text-sm font-semibold">More ${where} (${titles.length - 6})</summary>${programmeCards(titles.slice(6))}</details>` : ""}
  </section>`;
}

function historySection(history) {
  if (!history) return "";
  const { weekly, seasonal } = history;
  if (!weekly && !seasonal.length) return "";
  return `<section class="discovery-section mb-6" data-m="1" aria-labelledby="history">
    <h3 tabindex="-1" id="history" class="guide-band flex min-h-12 items-center">
      <span class="guide-band-title text-2xl leading-none">Local patterns</span>
    </h3>
    ${weekly ? `<p class="mt-3 text-sm">Showtime first spotted ${weekly.count} of the last ${weekly.total} weekly programmes on a <strong>${esc(weekly.weekday)}</strong>. The median time on that day was <strong>${esc(weekly.time)}</strong> UK time.</p>` : ""}
    ${seasonal.length ? `<p class="mt-3 text-sm text-base-content/75">These titles have played here in the same month in previous years. A return is unconfirmed.</p>
      ${programmeCards(seasonal)}` : ""}
  </section>`;
}

function discoveryResults(search) {
  const type = search ? "search" : "horizon";
  const request = state[type];
  const nearby = search ? null : state.data.nearby;
  const patterns = search ? "" : historySection(state.data.history);
  const { following, films, discovery } = state.data;
  const query = norm(state.q);
  const saved = following.filter((f) => !search || (query ? norm(f.title).includes(query) : f.title.includes(state.q.trim())));
  const known = new Set([...films, ...following].map((f) => f.tmdbId));
  const more = (request?.films ?? []).filter((f) => !known.has(f.tmdbId));
  const note = discovery ? "We'll check for UK cinema dates and local tickets." : "Follow checks need a TMDB key. Your saved films are still here.";
  let html = discoverySection("following", "You're following", note, saved, 4);
  if (!discovery) return html + patterns + nearbySection(nearby);
  if (!request || request.error) {
    const action = search && !request ? `Search TMDB for “${esc(state.q.trim())}”` : "Try again";
    return html + patterns + nearbySection(nearby) + `<div class="discovery-prompt">
      <p>${request ? esc(request.error) : "Find a film before ODEON lists it and star it for alerts."}</p>
      <button type="button" data-explore="${type}" class="btn btn-sm">${icon("search", "size-4")}${action}</button>
    </div>`;
  }
  if (request.loading) return html + `<p class="flex items-center gap-3 py-6 text-sm" role="status"><span class="loading loading-spinner loading-sm"></span>Checking TMDB…</p>`;
  if (request.partial) html += '<p role="status" class="py-3 text-sm">Some TMDB results are temporarily unavailable. <button class="link" data-explore="horizon">Try again</button></p>';
  if (request.scheduleUnavailable || request.scheduleStale) html += `<p class="py-2 text-sm" role="status">${request.scheduleStale ? "Using the last distributor schedule." : "Distributor schedule temporarily unavailable."}</p>`;
  const returns = request.returns ?? [];
  if (!more.length && !returns.length && !nearby && !patterns) return html + `<p class="py-6 text-sm text-base-content/70" role="status">${search ? "No additional matches on TMDB." : "No other films to show just yet."}</p>`;
  if (search) return html + discoverySection("elsewhere", "More films on TMDB",
    "Star a film to follow it before ODEON lists it. Years refer to the original release.", more, 8);
  const possible = more.filter((f) => f.anniversary && !f.distribution);
  const releases = more.filter((f) => f.ukDate || f.distribution).sort((a, b) =>
    (a.distribution?.date ?? a.ukDate).localeCompare(b.distribution?.date ?? b.ukDate));
  const links = [
    saved.length && '<button data-jump="following">Following</button>',
    patterns && '<button data-jump="history">Local patterns</button>',
    returns.length && '<button data-jump="scheduled">Scheduled returns</button>',
    nearby && `<button data-jump="nearby">${nearby.area ? `In ${esc(nearby.area)}` : "Nearby"}</button>`,
    releases.length && '<button data-jump="uk-dates">UK dates</button>',
    possible.length && '<button data-jump="anniversaries">Possible returns</button>',
  ].filter(Boolean);
  const jumps = links.length > 1 ? `<nav class="discovery-links" aria-label="On the horizon">${links.join("")}</nav>` : "";
  return jumps + html + patterns + scheduledReturns(returns) + nearbySection(nearby) + discoverySection("uk-dates", "Cinema dates",
    "Upcoming UK dates from TMDB and UK &amp; Ireland distributor listings. Local screenings are unconfirmed.", releases, 8)
    + discoverySection("anniversaries", "Possible returns",
      "These films have milestones coming up. No cinema return has been confirmed here.", possible, 11);
}

function renderTimeline() {
  artObserver.disconnect();
  programmeRows.length = 0;
  const el = $("#timeline");
  el.removeAttribute("aria-busy");
  const films = listed();
  const search = Boolean(state.q.trim());
  const filtered = search || state.filter === "rere";
  const result = $("#result-count");
  result.hidden = !filtered;
  result.textContent = filtered ? search ? `${films.length} at ODEON` : plural(films.length, "re-release") : "";
  if (!filtered && state.period === "horizon") {
    const retry = state.horizon?.partial || state.horizon?.error || state.horizon?.scheduleUnavailable || state.horizon?.scheduleStale;
    if (state.data.discovery && (!state.horizon || Date.now() - state.horizon.at > (retry ? 1 : 12) * 3600_000)) return explore("horizon");
    el.innerHTML = discoveryResults(false);
    if (state.data.discovery) {
      for (const card of $$("[data-programme]", el)) artObserver.observe(card);
    }
    return;
  }
  const extra = search && state.filter === "all" ? discoveryResults(true) : "";
  if (!films.length) {
    const msg = search
      ? `No matching ODEON listings for “${esc(state.q.trim())}”.`
      : state.filter === "rere"
        ? "No re-releases announced right now. They usually appear a few weeks before they open."
        : "Nothing announced yet. ODEON adds films a few weeks to months ahead.";
    el.innerHTML = `<p class="py-6 text-center text-base-content/70 wrap-anywhere">${msg}</p>` + extra;
    return;
  }

  const now = !filtered && state.period === "now";
  const groups = now ? new Map([["now", films]]) : releaseGroups(films);
  const listings = [...groups].map(([ym, list]) => {
    const title = now ? "Showing now" : monthTitle(ym);
    const count = !filtered && state.period === "upcoming" ? `${list.length} upcoming` : plural(list.length, "film");
    return `<section class="mb-6" data-m="${now ? 0 : month(list[0])}" aria-labelledby="m-${esc(ym)}">
  <h3 id="m-${esc(ym)}" class="guide-band flex min-h-12 items-center justify-between gap-2">
    <span class="guide-band-title text-2xl leading-none">${title}</span>
    <span class="text-sm font-semibold tabular-nums">${count}</span>
  </h3>
  <ol class="catalogue">${list.map((f) => filmRow(f, now)).join("")}</ol>
</section>`;
  }).join("");
  el.innerHTML = search && !state.search ? extra + listings : listings + extra;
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
  if (f.status === "following") {
    if (f.distribution) return "Awaiting local screenings.";
    if (f.ukDate) return `UK cinema date · ${discoveryDate(f)}<br>No local screenings announced.`;
    if (f.anniversary) return `${f.anniversary} years in ${fmt(f.anniversaryDate, { month: "long", year: "numeric" })}. A return to cinemas is unconfirmed.`;
    return f.watched ? "Following for future ODEON screenings." : "No current ODEON listing. Star this film to follow future screenings.";
  }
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
    ? `ODEON lists ${longDay(f.releaseDate)} · awaiting local times`
    : `Released ${dayMonth(f.releaseDate)} · no screenings here yet`;
}

function renderDetails() {
  const f = film(state.detailsKey);
  if (!f) return $("#details").close();
  const nearby = state.data.nearby?.titles.find((item) => norm(item.title) === norm(f.title) && norm(f.title));
  const links = [
    f.trailer && `<a class="link link-hover inline-flex items-center gap-1.5" href="${esc(f.trailer)}" target="_blank" rel="noopener">${icon("play", "size-3.5")}Trailer</a>`,
    f.status !== "bookable" &&
      `<a class="link link-hover inline-flex items-center gap-1" href="${esc(f.url)}" target="_blank" rel="noopener">${f.status === "following" ? "TMDB" : "ODEON"} page${icon("arrow", "size-3.5")}</a>`,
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
    <p class="mb-1 text-xs font-semibold tracking-widest uppercase">${f.status === "following" ? "On the horizon" : esc(state.data.cinema)}</p>
    <h2 id="d-title" class="text-3xl font-bold leading-tight text-balance">${titleHtml(f)}</h2>
    <p class="mt-2 text-sm">${meta(f, 20, [f.event && "Event", f.status === "following" && f.originalYear])}</p>
    <p class="mt-2 text-sm">${detailsStatus(f)}</p>
    ${f.distribution ? `<p class="mt-2 text-sm">UK &amp; Ireland · ${discoveryDate(f)}${state.data.scheduleStatus === "stale" ? " (cached)" : ""}<br>${esc(f.distribution.distributor)} · ${scheduleLink}</p>` : ""}
    ${reTag(f, "mt-2")}
  </div>
  <button type="button" class="btn btn-circle absolute right-3 top-3 border-0 bg-black/70 text-white" data-close aria-label="Close">${icon("x", "size-5")}</button>
</div>
${f.synopsis ? `<details id="about-film" class="border-b border-base-300 px-5 py-3" ${expanded ? "open" : ""}>
  <summary class="cursor-pointer font-semibold">About the film</summary>
  <p class="mt-2 text-[0.9375rem] leading-relaxed text-base-content/85">${esc(f.synopsis)}</p>
</details>` : ""}
${state.data.scores && f.tmdbId && f.status !== "following" ? `<div id="d-scores" class="px-5"></div>` : ""}
${nearby ? `<p class="px-5 pt-4 text-sm">Same title listed at ${venueLinks(nearby.venues)}. Check the edition and times with the cinema.</p>` : ""}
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

// How full a showing is: a 3px bar, ink below 70%, amber from 70% and red from 90%,
// with the seats left spelled out in ink once it's getting tight.
function seatLine(s, seat, icons, pending) {
  const extras = icons ? `<span class="flex gap-1 text-base-content/60">${icons}</span>` : "";
  if (s.soldOut) return `<span class="mt-1.5 flex items-center gap-1.5 text-[0.6875rem] font-semibold leading-none">Sold out${extras}</span>`;
  const tone = !seat ? "" : seat.pct >= 90 ? "seat-error" : seat.pct >= 70 ? "seat-warning" : "";
  const left =
    seat && seat.pct >= 70
      ? `<span class="text-[0.6875rem] font-semibold leading-none tabular-nums">${seat.available} left</span>`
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
  // Small batches in page order, re-rendering after each, so the first day fills in first.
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
  const seat = s.seat;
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
  const showings = every.filter((s) => pick === "all" || s.format === pick)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const visible = showings.map((s) => withAvailability(s, state.seats.get(s.id)?.v));
  const selected = visible.find((s) => s.id === state.screening && s.bookUrl);
  if (!selected) state.screening = null;
  updateBooking(f, selected, !visible.some((s) => s.bookUrl));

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
  if (seats) loadSeats(f, showings);
}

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
  const top = main.getBoundingClientRect().top + window.scrollY - stickyTop();
  if (window.scrollY > top) window.scrollTo({ top });
}

function selectPeriod(period) {
  if (!period || !state.data) return;
  state.period = period;
  renderTimeline();
  scrollListingsIntoView();
}

$("#period-picker").addEventListener("change", (e) => selectPeriod(e.target.value));

function setQuery(q) {
  if (state.q !== q) state.search = null;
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
  if (t.dataset.explore) return explore(t.dataset.explore);
  if (t.dataset.find) {
    $("#q").value = t.dataset.find;
    setQuery(t.dataset.find);
    $("#q").focus({ preventScroll: true });
    return explore("search");
  }
  if (t.dataset.jump) {
    const heading = document.getElementById(t.dataset.jump);
    heading.closest("section").scrollIntoView({ block: "start" });
    return heading.focus({ preventScroll: true });
  }
  if (t.hasAttribute("data-close")) return t.closest("dialog").close();
  if (t.id === "expand-stars") {
    const list = $("#starred");
    list.hidden = !list.hidden;
    t.setAttribute("aria-expanded", String(!list.hidden));
    return;
  }
  if (t.dataset.view) {
    setView(t.dataset.view);
    try {
      localStorage.setItem(viewKey, t.dataset.view);
    } catch {}
    return;
  }
  if (t.dataset.period) return selectPeriod(t.dataset.period);
  if (t.dataset.step) {
    const picker = $("#period-picker");
    return selectPeriod(picker.options[picker.selectedIndex + Number(t.dataset.step)]?.value);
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
