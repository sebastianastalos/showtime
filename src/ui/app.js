// Showtime watchlist page. Talks to /api/*, renders the listings guide.
// No framework: the page is small and the CSP allows only same-origin scripts.
import { PAGES, calendarEvent, displayTitle, formatRoute, lastShowing, nextShowings, parseRoute, posterUrls, withAvailability } from "./booking.js";

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const icon = (id, cls = "") => `<svg class="i-${id} ${cls}" aria-hidden="true"><use href="#i-${id}"/></svg>`;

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
  marking: new Set(), // film keys with a mark POST in flight
  detailsKey: null,
  times: new Map(), // film key -> {data|error|loading, at}
  seats: new Map(), // showtime id -> {v: {available, total} | null, at, loading?}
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
// One date style everywhere: "Fri 9 Jan", with the year only when it isn't obvious.
const needsYear = (iso) => {
  const d = parseDay(iso);
  return d.getFullYear() !== new Date().getFullYear() && Math.abs(d - parseDay(todayIso())) > 182 * 86_400_000;
};
const shortDay = (iso) => [fmt(iso, { weekday: "short" }), fmt(iso, { day: "numeric", month: "short" }), needsYear(iso) && parseDay(iso).getFullYear()].filter(Boolean).join(" ");
const longDay = (iso) => fmt(iso, { weekday: "long", day: "numeric", month: "long", ...(needsYear(iso) && { year: "numeric" }) }); // Friday 9 January
const dayMonth = (iso) => fmt(iso, { day: "numeric", month: "short", ...(needsYear(iso) && { year: "numeric" }) }); // 9 Jan

function clock(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const iso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return iso === todayIso() ? time : `${d.toLocaleDateString("en-GB", { weekday: "short" })} ${time}`;
}

// Separate facts on one line are set apart by this gap; facts that read as a phrase use words.
const GAP = "\u2003";
function runtime(min) {
  if (!min) return "";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h}h${m ? ` ${m}m` : ""}` : `${m}m`;
}
// The official BBFC symbol (via ODEON) where there is one, otherwise the rating in a chip of the same size.
const certChip = (text) => `<span class="bbfc-text">${esc(text)}</span>`;
function meta(f, size = 20, extra = []) {
  const rating = f.certIcon
    ? `<img class="bbfc" src="${esc(f.certIcon)}" alt="${esc(f.certificate)}" width="${size}" height="${size}" decoding="async">`
    : f.certificate ? certChip(f.certificate) : "";
  const rest = [runtime(f.runtime) && esc(runtime(f.runtime)), ...extra].filter(Boolean).join(GAP);
  return rating || rest ? `<span class="inline-flex flex-wrap items-center gap-x-1.5 align-top">${rating}${rest ? `<span>${rest}</span>` : ""}</span>` : "";
}
// Kinds of film the settings keep out of the lists. Starring an Indian-language film brings it back.
const isHidden = (f) => (f.event && !state.data.showEvents) || (f.indian && !f.watched && state.data.showIndian === false);
// Screening dates ODEON added in the last 48 hours.
const hasFresh = (f) => f.freshDates?.some((d) => d >= todayIso());
const tagNew = (text = "New") => `<span class="tag-new">${esc(text)}</span>`;
// The last listed day of a showing film, when the cinema already lists later days for others.
const listedUntil = () => state.data?.films.reduce((max, f) => (f.lastDate > max ? f.lastDate : max), "") ?? "";
function lastTag(f) {
  const last = lastShowing(f, todayIso(), listedUntil());
  if (!last) return "";
  const days = daysUntil(last);
  return `<span class="tag-last">Last showing ${days === 0 ? "today" : days === 1 ? "tomorrow" : esc(fmt(last, { weekday: "short" }))}</span>`;
}
// The next day a film shows: "Today", "Tomorrow", "Next Thu" this week, else "Next Sat 2 Jan".
const nextDay = (iso) => {
  const days = daysUntil(iso);
  return days <= 0 ? "Today" : days === 1 ? "Tomorrow" : `Next ${days < 7 ? fmt(iso, { weekday: "short" }) : shortDay(iso)}`;
};
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// Booked is the owner's own mark, saved on the server: a label, and no final-week reminder.
// A starred film whose run here ended a week or more ago is filed under Past without a mark.
const markOf = (f) => f?.mark?.state ?? null;
const MARK_LABEL = { booked: "Booked" };
const tagMark = (f) => (markOf(f) ? `<span class="tag-mark">${icon("check")}${MARK_LABEL[markOf(f)]}</span>` : "");
const PAST_DAYS = 7;
const isPast = (f) => f.status !== "bookable" && Boolean(f.lastShown) && daysUntil(f.lastShown) <= -PAST_DAYS;

// "Mark booked" is a toggle (pressing it again removes the mark); Clear says so in words.
function markControls(f) {
  const booked = markOf(f) === "booked";
  return `<button type="button" class="btn btn-sm" data-mark="${esc(f.key)}" data-mark-to="booked" aria-pressed="${booked}" aria-label="Mark ${esc(f.title)} booked">${booked ? icon("check") : ""}Mark booked</button>${
    booked ? `<button type="button" class="btn btn-sm btn-g" data-mark="${esc(f.key)}" data-mark-to="" aria-label="Clear the Booked mark on ${esc(f.title)}">Clear</button>` : ""
  }`;
}

const norm = (s) =>
  String(s)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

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
    const r = await fetch("/api/films", { cache: "no-cache" });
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
    if (first) {
      for (const id of ["#timeline", "#starred"]) $(id).classList.add("fade-in"); // out of the skeleton
      // A reload or shared address with a film opens it over the page it names.
      const { film: key } = parseRoute(location.hash);
      if (key && film(key)) openDetails(key);
      else if (key) writeRoute("replace", null);
    }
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
  if (!saved && !result) return unstarred.get(key) ?? null;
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

// On a phone the modes scroll away under the header and only the filter row stays pinned.
const phone = matchMedia("(width <= 760px)");
const browseTuck = () => (phone.matches ? $("#subbar").offsetTop : 0);
const stickyTop = () => $("#searchbar").offsetHeight + (getComputedStyle($("#browse")).position === "sticky" ? $("#browse").offsetHeight - browseTuck() : 0);

// Re-rendering above the reader (the Starred list on a phone) must not move what they're looking at.
function keepPlace(fn, anchorEl = null) {
  let anchor = anchorEl && !anchorEl.closest("dialog") ? anchorEl : null;
  if (!anchor && $("#details").open && state.detailsKey) anchor = $(`#timeline [data-open="${CSS.escape(state.detailsKey)}"]`);
  // At the top of the page there is no place to keep: stay at the top.
  if (!anchor && window.scrollY > 0) {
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

// ODEON's own poster first, as it's the UK one, unless its original has turned out to be tiny.
const SMALL_POSTER = 300;
const smallPosters = new Set(); // ODEON poster addresses, without the query
const posterId = (url) => url.split("?")[0];
function posterSources(f, css) {
  const { odeon, tmdb } = posterUrls(f, css, window.devicePixelRatio || 1);
  const [src, fallback] = odeon && tmdb && smallPosters.has(posterId(odeon)) ? [tmdb, odeon] : [odeon ?? tmdb, odeon && tmdb];
  return { src, backup: fallback ? ` data-fallback="${esc(fallback)}"` : "" };
}
const LARGE_ART = new Set(["rounded-field", "hz-poster"]); // cards; everything else is a thumbnail

function poster(f, cls) {
  const { src, backup } = posterSources(f, LARGE_ART.has(cls) ? 200 : 100);
  if (!src) return posterless(cls, initial(f), f.title);
  return `<img class="poster shrink-0 object-cover ${cls}" src="${esc(src)}" alt="" loading="lazy" decoding="async" data-title="${esc(f.title)}" data-initial="${esc(initial(f))}"${backup}>`;
}

function reTag(f) {
  if (!f.reRelease) return "";
  const label = f.distribution?.age ? `${ordinal(f.distribution.age)} anniversary` : "Re-release";
  return `<span class="release-label">${label}${f.originalYear ? `, ${esc(f.originalYear)}` : ""}</span>`;
}

const STATE_LABEL = { now: "Showing now", sale: "Tickets on sale", await: "Awaiting tickets", track: "Not at your cinema yet" };
function bookingState(f) {
  if (f.status === "following") return "track";
  if (f.status !== "bookable") return "await";
  return f.releaseDate?.slice(0, 10) <= todayIso() ? "now" : "sale";
}

function isNewSale(f) {
  return bookingState(f) === "sale" && f.saleSince > Date.now() - 864e5;
}

function bookingLabel(f, text) {
  const key = bookingState(f);
  return `<span class="st st-${key}"><i aria-hidden="true"></i>${esc(text ?? STATE_LABEL[key])}</span>`;
}

// The verb is Star; aria-pressed says whether it's starred, so the name never changes.
function starButton(f, cls = "") {
  return `<button type="button" class="star ${cls}" data-star="${esc(f.key)}" aria-pressed="${Boolean(f.watched)}" aria-label="Star ${esc(f.title)}">${icon("star")}</button>`;
}

function renderAll() {
  renderStatus();
  renderFilter();
  renderRail();
  renderTimeline();
  if ($("#details").open && state.detailsKey) {
    // A background refresh must not drop keyboard focus out of the open sheet.
    const inSheet = $("#d-body").contains(document.activeElement);
    const at = document.activeElement;
    const restore = timesFocus() ?? (at.hasAttribute("data-calendar") ? "#details [data-calendar]" :
      at.hasAttribute("data-mark-to") ? `#d-body [data-mark-to="${at.dataset.markTo}"]` :
      at.closest("#booking") ? "#booking a" : null);
    renderDetails();
    if (inSheet) ((restore && $(restore)) ?? $("#d-body [data-star]") ?? $("#d-body [data-close]"))?.focus({ preventScroll: true });
  }
  renderSettings();
}

// Discord can refuse a message (a deleted webhook, a bad payload). The warning about it
// would go to the same webhook, so the page is the only place to say so.
function deliveryProblem(e) {
  if (!e || (e.resolvedAt && !e.setAside?.length)) return "";
  const missed = e.setAside?.length ? ` Alerts for ${e.setAside.slice(0, 3).join(", ")}${e.setAside.length > 3 ? ` and ${e.setAside.length - 3} more` : ""} couldn't be sent.` : "";
  return e.resolvedAt
    ? missed.trim()
    : `Discord is refusing Showtime's messages${e.status ? ` (HTTP ${e.status})` : ""}, so alerts aren't arriving.${missed}`;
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
      : deliveryProblem(d.deliveryError);
  $("#sync").classList.toggle("stale", Boolean(problem));
  $("#health-dot").classList.toggle("hidden", !problem);
  $("#open-settings").setAttribute("aria-label", !problem ? "Settings" : state.loadError ? "Settings (can't reach Showtime)" : d.lastError ? "Settings (checks are failing)" : "Settings (Discord alerts aren't arriving)");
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
  $("#filter").setAttribute("aria-pressed", String(state.filter === "rere"));
}

// ---------- favourites ----------

// Strip and page order: on sale, showing, awaiting (soonest first), not here yet.
const FAV_ORDER = { sale: 0, now: 1, await: 2, track: 3 };
const FAV_GROUPS = [
  ["sale", ""],
  ["now", ""],
  ["await", "Countdown to the date at your cinema"],
  ["track", "Followed for a UK date or a local listing"],
];
const FAV_FILTERS = [["all", "All"], ...FAV_GROUPS.map(([id]) => [id, STATE_LABEL[id]])];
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
  if (s === "sale") return date ? `From ${shortDay(date)}` : "";
  if (s === "now") return f.lastDate ? `Until ${shortDay(f.lastDate)}` : "";
  if (s === "await") return date ? `${shortDay(date)}${GAP}${countdown(date).replace(/^\d/, "in $&")}` : "Date TBC";
  if (f.distribution) return `UK ${dayMonth(f.distribution.date)}`;
  return f.ukDate ? `UK ${dayMonth(f.ukDate)}` : "UK date TBC";
}

// ---------- next showings: one tap from a starred film to ODEON's seat picker ----------

const NEXT_FILMS = 8; // starred films whose times the strip fetches
function seatState(s) {
  if (s.soldOut || !s.bookUrl) return { text: "Sold out", off: true };
  const seat = s.seat;
  if (!seat) return { text: "" };
  if (seat.available < 20 || seat.pct >= 88) return { text: `${plural(seat.available, "seat")} left`, few: true };
  return { text: seat.pct >= 50 ? "Filling up" : "Plenty of seats" };
}
const meter = (pct, pending) =>
  `<span class="seat-meter${pending ? " pending" : ""}" aria-hidden="true">${pct != null ? `<i data-pct="${pct}"></i>` : ""}</span>`;

const nextTimes = (f) => `<div class="nx-host" data-next="${esc(f.key)}">${nextInner(f)}</div>`;
function nextInner(f) {
  const hit = state.times.get(f.key);
  if (timesPending(hit)) {
    if (!hit) loadTimes(f);
    return `<div class="nx" aria-hidden="true"><span class="nx-day">&nbsp;</span><span class="nx-sk"></span><span class="nx-sk"></span><span class="nx-sk"></span></div>`;
  }
  if (Date.now() - hit.at > TIMES_TTL_MS) loadTimes(f);
  const next = hit.data && nextShowings(hit.data.days);
  if (!next) return `<p class="nx-none">${hit.error ? "Couldn’t load times" : "No more showings listed"}</p>`;
  const shown = next.showings.map((s) => withAvailability(s, state.seats.get(s.id)?.v));
  queueSeats(shown, f.key);
  const day = relDay(next.date);
  return `<ul class="nx" aria-label="Next showings, ${esc(day)}">
    <li class="nx-day" aria-hidden="true">${esc(day)}</li>
    ${shown.map((s) => {
      const a = seatState(s);
      const time = londonTime(s.startsAt);
      const label = [`Book ${time}`, s.format, day, a.text].filter(Boolean).join(", ");
      const body = `<b>${time}</b><small>${esc(s.format)}${a.few ? `\u2002<em>${esc(String(s.seat.available))}</em>` : ""}</small>${meter(s.soldOut ? 100 : s.seat?.pct, !state.seats.get(s.id) || state.seats.get(s.id).loading)}`;
      return a.off
        ? `<li data-sid="${esc(s.id)}"><span class="nx-time out" role="img" aria-label="${esc(label)}">${body}</span></li>`
        : `<li data-sid="${esc(s.id)}"><a class="nx-time${a.few ? " few" : ""}" href="${esc(s.bookUrl)}" target="_blank" rel="noopener" aria-label="${esc(label)}">${body}</a></li>`;
    }).join("")}
    ${next.more ? `<li><button type="button" class="nx-more" data-open="${esc(f.key)}" aria-label="All times for ${esc(f.title)}">+${next.more}</button></li>` : ""}
  </ul>`;
}

function railItem(f) {
  const s = bookingState(f);
  const bookable = f.status === "bookable";
  const tags = [tagMark(f), isNewSale(f) && tagNew(), lastTag(f)].filter(Boolean).join("");
  return `<li class="rl-item${isNewSale(f) ? " is-new" : ""}">
  <button type="button" class="rl-film" data-open="${esc(f.key)}">
    ${poster(f, "rl-thumb")}
    <span class="rl-tx">
      <span class="rl-t">${titleHtml(f)}</span>
      <span class="rl-s">${bookingLabel(f)}${railStatus(f) ? `<span>${esc(railStatus(f))}</span>` : ""}${tags}</span>
    </span>
  </button>
  ${bookable && s !== "track" && state.page === "films" ? nextTimes(f) : ""}
</li>`;
}

function renderRail() {
  const favs = favourites().filter((f) => !isPast(f)); // finished runs live on the Favourites page only
  const newCount = favs.filter((f) => isNewSale(f)).length;
  $("#rail").hidden = !favs.length;
  $("#starred-count").textContent = favs.length ? plural(favs.length, "film") : "";
  const news = $("#starred-news");
  news.textContent = newCount ? `${newCount} just on sale` : "";
  news.hidden = !newCount;
  const showing = favs.filter((f) => f.status === "bookable").slice(0, NEXT_FILMS);
  $("#starred").innerHTML = [...showing, ...favs.filter((f) => !showing.includes(f))].map(railItem).join("");
  settleBars($("#starred"));
  $("#fav-count").textContent = favs.length || "";
  updateFades();
}

const favStar = (f) =>
  `<button type="button" class="star" data-star="${esc(f.key)}" aria-pressed="${Boolean(f.watched)}" aria-label="Star ${esc(f.title)}">${icon("star")}</button>`;

let menuSeq = 0;
function favRow(f) {
  const s = bookingState(f);
  const date = favDate(f);
  let sub;
  let cd = "";
  let action = "";
  const fresh = hasFresh(f) ? tagNew("New dates") : "";
  if (isPast(f)) {
    sub = [`Last shown ${shortDay(f.lastShown)}`];
  } else if (s === "now") {
    sub = [f.lastDate ? `Showing until ${shortDay(f.lastDate)}` : "In cinemas"];
    action = `<button type="button" class="btn btn-sm fv-only-d" data-open="${esc(f.key)}">All times</button>`;
  } else if (s === "sale") {
    sub = [date ? `From ${shortDay(date)}` : "Booking open"];
    cd = date ? countdown(date) : "";
    action = `<button type="button" class="btn btn-sm fv-only-d" data-open="${esc(f.key)}">All times</button>`;
  } else if (s === "await") {
    sub = [date ? shortDay(date) : "Date TBC", f.reRelease && `Re-release${f.originalYear ? `, ${f.originalYear}` : ""}`];
    cd = date ? countdown(date) : "";
  } else {
    sub = [f.distribution ? `Scheduled for ${shortDay(f.distribution.date)}` : f.ukDate ? `UK release ${shortDay(f.ukDate)}` : "Not listed yet"];
    cd = date ? countdown(date) : "";
  }
  const line = [esc(sub.filter(Boolean).join(GAP)), tagMark(f), lastTag(f), fresh].filter(Boolean).join(" ");
  const menu = `fvm-${++menuSeq}`;
  return `<li class="frow">
  <button type="button" class="fv-art-btn" data-open="${esc(f.key)}" tabindex="-1" aria-hidden="true">${poster(f, "fv-art")}</button>
  <span class="fv-tx">
    <button type="button" class="fv-title" data-open="${esc(f.key)}">${titleHtml(f)}</button>
    <span class="fv-meta">${line}</span>
    ${f.status === "bookable" ? nextTimes(f) : ""}
  </span>
  ${cd ? `<span class="fv-cd fv-cd-${s}">${esc(cd)}</span>` : ""}
  ${action}
  <div class="fv-menu">
    <button type="button" class="btn btn-sm btn-g btn-icon fv-more" data-menu="${menu}" aria-expanded="false" aria-controls="${menu}" aria-label="More for ${esc(f.title)}" title="Mark booked">${icon("more")}</button>
    <div class="fv-pop" id="${menu}" hidden>${markControls(f)}</div>
  </div>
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
  <div class="fv-sechead"><h2 id="fv-tl-h" class="fv-h2">Next ten weeks</h2><span class="fv-meta">Dates at your cinema</span></div>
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
  return `<article class="hero-new" aria-labelledby="fv-hero-t">
  <button type="button" class="fv-art-btn" data-open="${esc(f.key)}" tabindex="-1" aria-hidden="true">${poster(f, "fv-hero-art")}</button>
  <div class="fv-hero-tx">
    <span class="fv-hero-state">${bookingLabel(f)}${tagNew("New")}${f.saleSince ? `<span class="fv-meta">since ${esc(clock(f.saleSince))}</span>` : ""}</span>
    <div class="fv-hero-title"><h2 id="fv-hero-t" class="fv-h1">${titleHtml(f)}</h2>${favStar(f)}</div>
    <span class="fv-meta">${meta(f, 20, [date && esc(shortDay(date)), date && daysUntil(date) > 0 && `${countdown(date)} to go`])}</span>
    <div class="fv-actions">
      <button type="button" class="btn btn-p" data-open="${esc(f.key)}">Choose a time</button>
      ${f.url ? `<a class="btn" href="${esc(f.url)}" target="_blank" rel="noopener">ODEON page ${icon("arrow")}</a>` : ""}
    </div>
  </div>
</article>`;
}

function favEmpty() {
  // Real suggestions only: the next few dated releases here that aren't starred.
  const suggest = (state.data?.films ?? [])
    .filter((f) => !f.watched && !isHidden(f) && f.status !== "bookable" && f.releaseDate > todayIso())
    .slice(0, 3);
  return `<div class="empty">
  <span class="ic">${icon("star", "fv-ic-lg")}</span>
  <h2 class="fv-h2">Nothing starred yet</h2>
  <p class="fv-lede">Star a film and Showtime will watch your cinema for you, alerting you the moment tickets go on sale.</p>
  <div class="fv-actions fv-center">
    <button type="button" class="btn btn-p" data-page="films">Browse upcoming films</button>
    <button type="button" class="btn" data-page="horizon">Explore On the horizon</button>
  </div>
  ${
    suggest.length
      ? `<div class="fv-suggest">
    <p class="fv-label">Coming soon</p>
    <ul>${suggest
      .map(
        (f) => `<li class="frow">
      <button type="button" class="fv-art-btn" data-open="${esc(f.key)}" tabindex="-1" aria-hidden="true">${poster(f, "fv-art")}</button>
      <span class="fv-tx"><button type="button" class="fv-title" data-open="${esc(f.key)}">${titleHtml(f)}</button><span class="fv-meta">${esc(shortDay(f.releaseDate))}</span></span>
      <button type="button" class="btn btn-sm" data-star="${esc(f.key)}" aria-pressed="false" aria-label="Star ${esc(f.title)}">${icon("star")}Star</button>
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
  const starred = favourites();
  // Finished runs drop out of the main list into a collapsed group below it.
  const favs = starred.filter((f) => !isPast(f));
  const pastFilms = starred.filter(isPast);
  const counts = { all: favs.length, sale: 0, now: 0, await: 0, track: 0 };
  for (const f of favs) counts[bookingState(f)]++;
  if (favFilter !== "all" && !counts[favFilter]) favFilter = "all";
  const d = state.data;
  const sub = starred.length
    ? [plural(starred.length, "film"), d.checkedAt && `Checked ${clock(d.checkedAt)}${d.nextCheckAt ? `, next ${clock(d.nextCheckAt)}` : ""}`].filter(Boolean).join(GAP)
    : "Films you star appear here";
  const filters = favs.length
    ? `<div class="seg" role="group" aria-label="Filter by booking state" data-scroller>${FAV_FILTERS.filter(([id]) => id === "all" || counts[id]).map(
        ([id, label]) =>
          `<button type="button" data-fav-filter="${id}" aria-pressed="${favFilter === id}">${label}<span class="n">${counts[id]}</span></button>`,
      ).join("")}</div>`
    : "";

  let body;
  if (!starred.length) body = favEmpty();
  else if (!favs.length) body = `<p class="fv-lede fv-none">Nothing starred is coming up. Finished runs are below.</p>`;
  else {
    const hero = (favFilter === "all" || favFilter === "sale") && favs.find((f) => isNewSale(f));
    const groups = FAV_GROUPS.filter(([id]) => favFilter === "all" || favFilter === id)
      .map(([id, note]) => {
        const rows = favs.filter((f) => bookingState(f) === id && f !== hero);
        if (!rows.length) return "";
        return `<section class="fv-section fv-group" aria-labelledby="fv-g-${id}">
  <div class="fv-sechead"><h2 id="fv-g-${id}" class="fv-ghead st-${id}"><i aria-hidden="true"></i>${STATE_LABEL[id]}</h2>${note ? `<span class="fv-meta">${note}</span>` : ""}</div>
  <ul>${rows.map(favRow).join("")}</ul>
</section>`;
      })
      .join("");
    body = `${hero ? favHero(hero) : ""}${favFilter === "all" ? favTimeline(favs) : ""}${groups}`;
  }
  body += favArchive("past", "Past", "Runs here that ended a week or more ago. A new run brings a film back up.", pastFilms);

  box.innerHTML = `<div class="fv-page" data-fav-page>
  <header class="fv-head">
    <div><h1 class="page-title">Favourites</h1><p class="fv-meta">${esc(sub)}</p></div>
    ${filters}
  </header>
  ${body}
</div>`;
  settleBars(box);
  updateFades();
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

// Collapsed groups under the main list; whether each is open survives re-renders.
const archiveOpen = { past: false };
function favArchive(id, title, note, films) {
  if (!films.length) return "";
  return `<details class="fv-section fv-group fv-archive" data-archive="${id}"${archiveOpen[id] ? " open" : ""}>
  <summary class="fv-sechead"><h2 id="fv-g-${id}" class="fv-ghead">${title}<span class="fv-n">${films.length}</span></h2><span class="fv-meta">${note}</span></summary>
  <ul aria-labelledby="fv-g-${id}">${films.map(favRow).join("")}</ul>
</details>`;
}
document.addEventListener("toggle", (e) => {
  const id = e.target.dataset?.archive;
  if (id) archiveOpen[id] = e.target.open;
}, true);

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

// "December" this year, "January 2027" otherwise: the same words on the tab and the heading.
function monthTitle(ym) {
  return fmt(`${ym}-01`, { month: "long", ...(ym.slice(0, 4) !== todayIso().slice(0, 4) && { year: "numeric" }) });
}

// Two primary modes, then the months of Upcoming as a quieter strip. A month tab holds
// exactly the films its Upcoming heading counts.
function renderPeriods(periods) {
  const previous = document.activeElement?.dataset.period;
  const mode = state.period === "now" ? "now" : "upcoming";
  const modes = ["now", "upcoming"].filter((key) => periods.has(key)).map((key) => {
    const name = key === "now" ? "Showing now" : "Upcoming";
    const count = periods.get(key).length;
    return `<button type="button" data-period="${key}" aria-label="${name}, ${plural(count, "film")}" aria-pressed="${mode === key}">${name}<span>${count}</span></button>`;
  }).join("");
  const months = [...periods].filter(([key]) => /^\d{4}-\d{2}$/.test(key));
  const strip = [["upcoming", periods.get("upcoming") ?? [], "All months"], ...months.map(([key, list]) => [key, list, monthTitle(key)])]
    .map(([key, list, label]) => `<button type="button" data-period="${key}" aria-label="${label}, ${plural(list.length, "film")}" aria-pressed="${state.period === key}">${label}<span class="n">${list.length}</span></button>`)
    .join("");
  if ($("#modes").innerHTML !== modes) $("#modes").innerHTML = modes;
  const row = $("#months-row");
  row.hidden = mode !== "upcoming" || months.length < 2;
  const bar = $("#months");
  if (bar.innerHTML !== strip) {
    bar.innerHTML = strip;
    const current = $('[aria-pressed="true"]', bar);
    const scroller = phone.matches ? $("#subbar") : bar;
    if (current) {
      const left = current.getBoundingClientRect().left - scroller.getBoundingClientRect().left;
      if (left < 0 || left + current.offsetWidth > scroller.clientWidth) scroller.scrollLeft += left - (scroller.clientWidth - current.offsetWidth) / 2;
    }
  }
  if (previous) $(`#browse [data-period="${CSS.escape(previous)}"]`)?.focus({ preventScroll: true });
  updateMonthStep();
}

const isShowing = (f) => bookingState(f) === "now";
// Leaving soonest first; among films that leave together, the newest release.
const leavingFirst = (a, b) => (a.lastDate ?? "9999").localeCompare(b.lastDate ?? "9999") || b.releaseDate.localeCompare(a.releaseDate);

function listed() {
  const { films } = state.data;
  const today = todayIso();
  const words = norm(state.q).split(" ").filter(Boolean);
  const rere = state.filter === "rere";
  const browsing = !state.q.trim() && !rere;
  $("#periods").hidden = !browsing;
  if (!browsing) $("#months-row").hidden = true;
  const shown = films.filter((f) => (words.length || !isHidden(f)) && (!rere || f.reRelease));
  if (state.q.trim()) return words.length ? shown.filter((f) => words.every((word) => f._n.includes(word))) : [];

  const monthStart = today.slice(0, 7) + "-01";
  if (rere) return shown.filter((f) => f.releaseDate >= monthStart || f.status === "bookable");

  const periods = new Map();
  const now = shown.filter(isShowing).sort(leavingFirst);
  // Upcoming is everything dated this month or later that isn't already showing.
  const upcoming = shown.filter((f) => f.releaseDate >= monthStart && !isShowing(f));
  if (now.length) periods.set("now", now);
  if (upcoming.length) periods.set("upcoming", upcoming);
  for (const [ym, list] of releaseGroups(upcoming)) periods.set(ym, list);
  if (!periods.size) {
    $("#periods").hidden = true;
    return [];
  }
  if (!periods.has(state.period)) state.period = periods.has("upcoming") ? "upcoming" : periods.keys().next().value;
  renderPeriods(periods);
  return periods.get(state.period);
}

function filmRow(f, { sectionState = false } = {}) {
  const day = f.releaseDate?.slice(0, 10);
  const showing = isShowing(f);
  // A film that's showing says when you can next see it; its release date no longer matters.
  const date = showing && f.firstDate ? nextDay(f.firstDate) : day ? (day === todayIso() ? "Today" : shortDay(day)) : discoveryDate(f);
  const last = lastTag(f);
  const external = f.status === "following";
  const spec = external && f.anniversary && !f.distribution && !f.ukDate;
  const status = spec ? "Speculative" : f.distribution ? "Distributor date" : f.ukDate ? "UK cinema date" : "No local listing";
  const action = { now: "See times", sale: "Book tickets", await: "See details", track: "See details" }[bookingState(f)];
  // A section that already says the state (such as "Speculative") leaves it off each card.
  const label = sectionState ? "" : external && (spec || !f.watched) ? `<span class="st st-track"><i aria-hidden="true"></i>${status}</span>` : bookingLabel(f, showing && !last && f.lastDate ? `Showing until ${shortDay(f.lastDate)}` : undefined);
  const badge = isNewSale(f) ? tagNew() : hasFresh(f) ? tagNew("New dates") : "";
  return `<li class="film-entry">
  <button type="button" class="film-row listing-row" data-open="${esc(f.key)}">
    <span class="cover">${poster(f, "rounded-field")}<span class="action-hint" aria-hidden="true">${action}</span></span>
    <span class="film-copy">
      ${reTag(f)}
      <span class="clamp-2 film-title">${titleHtml(f)}</span>
      <span class="film-meta">${meta(f, 20, [esc(date), f.event && "Event"])}</span>
      ${label || badge || last || markOf(f) ? `<span class="film-state">${label}${tagMark(f)}${last}${badge}</span>` : ""}
    </span>
  </button>
  ${starButton(f)}
</li>`;
}

function discoveryDate(f) {
  if (f.distribution) return shortDay(f.distribution.date);
  if (f.ukDate) return shortDay(f.ukDate);
  if (f.anniversary) return `${f.anniversary} years in ${fmt(f.anniversaryDate, { month: "short", year: "numeric" })}`;
  return f.originalYear ?? "Date unknown";
}

function discoverySection(id, title, note, films, opts) {
  if (!films.length) return "";
  return `<section class="hz-sec" aria-labelledby="${id}">
    <div class="hz-head">
      <h2 tabindex="-1" id="${id}" class="hz-h2">${title}</h2>
      <span class="hz-meta">${plural(films.length, "film")}</span>
    </div>
    ${note ? `<p class="hz-note">${note}</p>` : ""}
    <ol class="catalogue">${films.map((f) => filmRow(f, opts)).join("")}</ol>
  </section>`;
}

const scheduleLink = '<a class="link" href="https://filmdistributorsassociation.com/release-schedule/all-future-releases/" target="_blank" rel="noopener">Film Distributors’ Association</a>';

// ---------- On the horizon ----------

// Programme rows match ODEON's own listings first, so a film that is already here shows its
// real state and star. Other rows are search targets; only a dated distributor row can be
// identified later, and then only the poster, the title's target and a star overlay change.
const programmeFilms = new Map();
const programmeRows = [];
const artwork = new Map();
let horizonShow = "all"; // "all" | "confirmed" | "speculative"

const hzTick = '<svg class="hz-tick" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5L20 7"/></svg>';
const hzTag = (tone, label) => `<span class="st st-${tone}"><i aria-hidden="true"></i>${label}</span>`;
const hzEdition = (row) => (row.label?.startsWith(row.title) ? row.label.slice(row.title.length).trim().replace(/^\((.*)\)$/, "$1") : "");
const hzRelease = (f) => f.distribution?.date ?? f.ukDate;

// The same film at this cinema: same title, and no sign that the row is an older film of that name.
function localMatch(row) {
  const title = norm(row.title);
  if (!title || !state.data) return null;
  const thisYear = Number(todayIso().slice(0, 4));
  return state.data.films.find((f) => {
    if (f._n !== title) return false;
    if (!row.year) return true;
    return f.originalYear ? String(f.originalYear) === String(row.year) : Number(row.year) >= thisYear - 1;
  }) ?? null;
}

// The same words as the rest of the app: a state is always a colour, a shape and a label.
function hzStatus(f) {
  return hzTag(bookingState(f), STATE_LABEL[bookingState(f)]);
}

function hzFind(row, cls = "") {
  return `<button type="button" class="btn btn-sm ${cls}" data-find="${esc(row.title)}" aria-label="Find ${esc(row.label ?? row.title)}">${icon("search")}Find</button>`;
}

const hzNoArt = (row) => `<span class="hz-none"><span class="hz-none-k">No artwork yet</span><span class="hz-none-t">${esc(displayTitle(row.title))}</span></span>`;

// The poster repeats the title button, so it stays out of the tab order and the accessibility tree.
// A local listing opens its film page at once; anything else searches until it's identified.
const hzTarget = (row, local) => (local ? `data-open="${esc(local.key)}"` : `data-find="${esc(row.title)}"`);
const hzArtBox = (row, local) =>
  `<div class="hz-artbox"><button type="button" class="hz-art hz-open" ${hzTarget(row, local)} data-art tabindex="-1" aria-hidden="true">${local ? poster(local, "hz-poster") : hzNoArt(row)}</button><span data-hz-star>${local ? starButton(local, "star-over") : ""}</span></div>`;

const hzTitleButton = (row, cls, local) =>
  `<button type="button" class="hz-open ${cls}" ${hzTarget(row, local)} aria-label="${local ? "Details for" : "Find"} ${esc(row.label ?? row.title)}">${titleHtml(row)}</button>`;

const hzRegister = (row, local) => `data-programme="${programmeRows.push(row) - 1}"${local ? " data-local" : ""}`;

function hzFeature(row) {
  const local = localMatch(row);
  const edition = hzEdition(row);
  const kicker = ["Featured", row.age && `${ordinal(row.age)} anniversary`, edition && !/anniversary/i.test(edition) && edition]
    .filter(Boolean).join(GAP);
  return `<article class="hz-feature" ${hzRegister(row, local)} aria-labelledby="hz-feat">
    <div class="hz-feature-bg" data-art-bg aria-hidden="true"></div>
    ${hzArtBox(row, local)}
    <div class="hz-feature-copy">
      <span class="hz-kicker">${esc(kicker)}</span>
      <h3 id="hz-feat" class="hz-display">${hzTitleButton(row, "hz-feature-title", local)}${row.year ? ` <span class="hz-year">${row.year}</span>` : ""}</h3>
      <p class="hz-body" data-synopsis ${local?.synopsis ? "" : "hidden"}>${esc(local?.synopsis ?? "")}</p>
      <dl class="hz-facts">
        <div><dt>Re-release</dt><dd><time datetime="${esc(row.date)}">${shortDay(row.date)}</time> in the UK &amp; Ireland</dd></div>
        ${row.distributor ? `<div><dt>Distributor</dt><dd>${esc(row.distributor)}</dd></div>` : ""}
        <div><dt>At your cinema</dt><dd data-status>${local ? hzStatus(local) : hzTag("track", "Not listed yet")}</dd></div>
      </dl>
      <div class="hz-actions">
        <button type="button" class="btn btn-p hz-open" ${hzTarget(row, local)}>See details</button>
      </div>
    </div>
  </article>`;
}

function hzReturn(row) {
  const local = localMatch(row);
  const edition = hzEdition(row);
  const kicker = [row.age ? `${ordinal(row.age)} anniversary` : edition || "Re-release", row.year].filter(Boolean).join(", ");
  return `<li class="hz-rr" ${hzRegister(row, local)}>
    ${hzArtBox(row, local)}
    <div class="hz-rr-copy">
      <span class="hz-kicker">${esc(kicker)}</span>
      ${hzTitleButton(row, "hz-rr-title", local)}
      <span class="hz-meta">UK &amp; Ireland from <time datetime="${esc(row.date)}">${shortDay(row.date)}</time></span>
      <span data-status>${local ? hzStatus(local) : ""}</span>
    </div>
  </li>`;
}

function hzProgrammeRow(row) {
  const local = localMatch(row);
  const edition = hzEdition(row);
  const credit = venueLinks(row.venues ?? []);
  return `<li class="hz-pg" ${hzRegister(row, local)}>
    <div class="hz-artbox"><button type="button" class="hz-art hz-open" ${hzTarget(row, local)} data-art tabindex="-1" aria-hidden="true">${local ? poster(local, "hz-poster") : hzNoArt(row)}</button></div>
    <div class="hz-pg-film">
      ${hzTitleButton(row, "hz-pg-title", local)}
      ${local ? hzStatus(local) : edition ? `<span class="hz-meta">${esc(edition)}</span>` : ""}
    </div>
    <div class="hz-pg-where">${credit}</div>
    <span class="hz-pg-action">${local ? starButton(local) : hzFind(row)}</span>
  </li>`;
}

const hzProgrammeList = (rows, where) =>
  `<ul class="hz-pgs"><li class="hz-pg-head" aria-hidden="true"><span></span><span>Film</span><span>${where}</span><span></span></li>${rows.map(hzProgrammeRow).join("")}</ul>`;

function applyArtwork(card, row, match) {
  if (!card.isConnected || !match) return;
  if (card.hasAttribute("data-local")) return; // the local listing already set everything
  if (match.tmdbPoster) {
    const art = { ...row, tmdbPoster: match.tmdbPoster };
    for (const slot of $$("[data-art]", card)) slot.innerHTML = poster(art, "hz-poster");
    const bg = $("[data-art-bg]", card);
    if (bg) bg.innerHTML = `<img src="https://image.tmdb.org/t/p/w500${esc(match.tmdbPoster)}" alt="" decoding="async">`;
  }
  // Only a dated distributor row is specific enough to star.
  if (!match.tmdbId || !row.date) return;
  const local = state.data.films.find((f) => f.tmdbId === match.tmdbId);
  programmeFilms.set(match.key, { ...match, distribution: row });
  const target = local ?? film(match.key);
  for (const button of $$(".hz-open", card)) {
    delete button.dataset.find;
    button.dataset.open = target.key;
    if (button.hasAttribute("aria-label")) button.setAttribute("aria-label", `Details for ${row.label ?? row.title}`);
  }
  const synopsis = $("[data-synopsis]", card);
  const text = local?.synopsis || match.synopsis;
  if (synopsis && text) {
    synopsis.textContent = text;
    synopsis.hidden = false;
  }
  const status = $("[data-status]", card);
  if (status && (local || status.closest(".hz-facts"))) status.innerHTML = local ? hzStatus(local) : hzTag("track", "Not listed yet");
  const slot = $("[data-hz-star]", card);
  if (slot && !slot.firstElementChild) slot.innerHTML = starButton(target, "star-over");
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

// The feature leads the section; the rest are cards. What every card shares is said once, here.
function returnsSection(rows) {
  if (!rows.length) return "";
  return `<section class="hz-sec hz-sec-first" aria-labelledby="hz-returns">
    <div class="hz-head">
      <h2 tabindex="-1" id="hz-returns" class="hz-h2">Re-releases &amp; restorations</h2>
      <span class="hz-meta">${plural(rows.length, "film")} dated for UK &amp; Ireland cinemas</span>
      <span class="hz-conf">${hzTick}Confirmed by the ${scheduleLink}. Not at your cinema unless marked.</span>
    </div>
    ${hzFeature(rows[0])}
    ${rows.length > 1 ? `<ul class="hz-rrs">${rows.slice(1).map(hzReturn).join("")}</ul>` : ""}
  </section>`;
}

function venueLinks(venues) {
  return venues.map((v) => `<a class="link link-hover" target="_blank" rel="noopener" href="${esc(v.url)}">${esc(v.name)}${v.stale ? " (cached)" : ""} ${icon("arrow", "inline size-3")}</a>`).join(", ");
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
      <h2 tabindex="-1" id="hz-nearby" class="hz-h2">Screening ${where}</h2>
      <span class="hz-meta">${plural(titles.length, "film")} at independent and repertory cinemas. Open a cinema for times.</span>
    </div>
    ${missing.length ? `<p class="hz-note" role="status">Listings unavailable for ${esc(missing.join(" and "))}.</p>` : ""}
    ${titles.length ? hzProgrammeList(titles.slice(0, 8), "Showing at") : `<p class="hz-empty">Nothing listed ${where} right now.</p>`}
    ${titles.length > 8 ? `<details id="nearby-more" class="hz-more" ${open ? "open" : ""}><summary>More ${where} (${titles.length - 8})</summary>${hzProgrammeList(titles.slice(8), "Showing at")}</details>` : ""}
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
      <h2 tabindex="-1" id="hz-uk" class="hz-h2">Coming to UK cinemas</h2>
      <span class="hz-meta">${plural(films.length, "film")} with national dates from TMDB and UK &amp; Ireland distributors</span>
    </div>
    ${[...months].map(([ym, list]) => `<h3 class="hz-month">${monthTitle(ym)}</h3>
    <ol class="catalogue">${list.map((f) => filmRow(f)).join("")}</ol>`).join("")}
  </section>`;
}

function hzPossible(films) {
  if (!films.length) return "";
  return `<section class="hz-sec" aria-labelledby="hz-possible">
    <div class="hz-head">
      <h2 tabindex="-1" id="hz-possible" class="hz-h2">Possible anniversary returns</h2>
      ${hzTag("track", "Speculative, nothing announced")}
    </div>
    <div class="speculative"><ol class="catalogue">${films.map((f) => filmRow(f, { sectionState: true })).join("")}</ol></div>
    <aside class="hz-how" aria-label="How these are chosen">
      <span class="hz-how-t">How these are chosen</span>
      <p>Well-known films from TMDB that reach a round-number anniversary in the next six months. Nothing has been announced. Star one and Showtime alerts you if a UK cinema date or a local screening appears.</p>
    </aside>
  </section>`;
}

function hzPrompt(type, request, search) {
  const action = search && !request ? `Search TMDB for “${esc(state.q.trim())}”` : "Try again";
  return `<div class="hz-prompt">
    <p>${request ? esc(request.error) : "Find a film before ODEON lists it and star it for alerts."}</p>
    <button type="button" data-explore="${type}" class="btn">${icon("search")}${action}</button>
  </div>`;
}

const hzChecking = '<p class="hz-status" role="status"><span class="loading loading-spinner loading-sm"></span>Checking TMDB…</p>';

function hzSearch(request, saved, more, discovery, local) {
  const note = discovery ? "Showtime checks these for UK cinema dates and local tickets." : "Star checks need a TMDB key. Your starred films are still here.";
  const html = discoverySection("following", "Starred, not at your cinema yet", note, saved);
  if (!discovery) return html;
  if (!request && autoSearches(local)) return html + hzChecking;
  if (!request || request.error) return html + hzPrompt("search", request, true);
  if (request.loading) return html + hzChecking;
  const partial = request.partial ? '<p role="status" class="hz-note">Some TMDB results are temporarily unavailable. <button type="button" class="hz-link" data-explore="search">Try again</button></p>' : "";
  if (!more.length) return html + partial + `<p class="hz-empty" role="status">No ${local ? "other " : ""}matches on TMDB.</p>`;
  return html + partial + discoverySection("elsewhere", local ? "More on TMDB" : "Matches on TMDB",
    "Star a film to follow it before ODEON lists it. Years refer to the original release.", more);
}

function hzPage(request, saved, more, discovery) {
  const nearby = state.data.nearby;
  const ready = discovery && request && !request.loading && !request.error;
  const notices = [];
  if (!discovery) notices.push('<p class="hz-note" role="status">Star checks need a TMDB key. Your starred films are still here.</p>');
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
  const confirmed = returnsSection(returns) + nearbySection(nearby) + hzUk(releases);
  const speculative = hzPossible(possible);

  // A long page: jump links with counts, in page order.
  const jumps = [
    ["hz-returns", "Re-releases", returns.length],
    ["hz-nearby", nearby?.area ? `In ${nearby.area}` : "Nearby", nearby?.titles.length ?? 0],
    ["hz-uk", "UK dates", releases.length],
    ["hz-possible", "Possible returns", possible.length],
  ].filter(([, , n]) => n);

  const view = $("#listings")?.dataset.view === "grid" ? "grid" : "list";
  const show = (value, label) => `<button type="button" data-hz-show="${value}" aria-pressed="${horizonShow === value}">${label}</button>`;
  const layout = (value, label, path) =>
    `<button type="button" data-view="${value}" aria-pressed="${view === value}" aria-label="${label}" title="${label}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">${path}</svg></button>`;
  const quiet = (text) => (ready || !discovery ? `<p class="hz-empty" role="status">${text}</p>` : "");

  return `<div class="hz" data-show="${horizonShow}">
    <header class="hz-top">
      <div class="hz-intro">
        <h1 class="page-title">On the horizon</h1>
        <p class="hz-lede">Re-releases, nearby repertory and new UK films. Star anything and Showtime tells you when it reaches your cinema.</p>
      </div>
      <div class="hz-controls">
        <div class="seg" role="group" aria-label="Certainty">
          ${show("all", "Everything")}${show("confirmed", "Confirmed")}${show("speculative", "Speculative")}
        </div>
        <div class="seg seg-icon" role="group" aria-label="Film layout">
          ${layout("grid", "Poster grid", '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>')}${layout("list", "List view", '<path d="M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11"/>')}
        </div>
      </div>
    </header>
    ${jumps.length > 1 ? `<nav class="hz-jump" aria-label="Sections on this page" data-scroller>${jumps.map(([id, label, n]) =>
      `<button type="button" class="hz-jump-b" data-jump="${id}">${esc(label)}${n ? `<span class="n">${n}</span>` : ""}</button>`).join("")}</nav>` : ""}
    ${notices.join("")}
    <div class="hz-group" data-certainty="confirmed">${confirmed || quiet("No confirmed releases to show just yet.")}</div>
    <div class="hz-group hz-group-spec" data-certainty="speculative">${speculative || quiet("No speculative returns right now.")}</div>
    <p class="hz-sources">UK &amp; Ireland re-release dates from the ${scheduleLink}. Film details and national dates from <a class="link" href="https://www.themoviedb.org/" target="_blank" rel="noopener">TMDB</a>. A screening is only confirmed for your cinema once ODEON lists it.</p>
  </div>`;
}

// Nothing here matches the title, so TMDB is asked without a press once typing pauses.
const SEARCH_PAUSE_MS = 600;
let searchTimer = null;
const autoSearches = (local) => !local && !state.search && state.filter === "all" && Boolean(state.data.discovery) && state.q.trim().length > 1;
function queueSearch(local) {
  clearTimeout(searchTimer);
  if (!autoSearches(local)) return;
  const q = state.q;
  searchTimer = setTimeout(() => {
    if (state.page === "films" && state.q === q && autoSearches(local)) explore("search");
  }, SEARCH_PAUSE_MS);
}

function discoveryResults(search, local = 0) {
  const request = state[search ? "search" : "horizon"];
  const { following, films, discovery } = state.data;
  const query = norm(state.q);
  // Keep match metadata when an anniversary suggestion has already been starred.
  const saved = following
    .filter((f) => !search || (query ? norm(f.title).includes(query) : f.title.includes(state.q.trim())))
    .map((f) => {
      const candidate = request?.films.find((item) => item.tmdbId === f.tmdbId);
      return candidate ? { ...candidate, ...f, ukDate: f.ukDate ?? candidate.ukDate, distribution: f.distribution ?? candidate.distribution } : f;
    });
  const known = new Set([...films, ...following].map((f) => f.tmdbId));
  const more = (request?.films ?? []).filter((f) => !known.has(f.tmdbId) && (search || !isHidden(f)));
  return search
    ? `<div class="hz hz-search">${hzSearch(request, saved, more, discovery, local)}</div>`
    : hzPage(request, saved, more, discovery);
}

// Horizon controls. Layout buttons also reach the shared data-view handler.
document.addEventListener("click", (e) => {
  const t = e.target.closest?.(".hz button");
  if (!t) return;
  const page = t.closest(".hz");
  const setShow = (value) => {
    horizonShow = page.dataset.show = value;
    for (const b of $$("[data-hz-show]", page)) b.setAttribute("aria-pressed", String(b.dataset.hzShow === value));
  };
  if (t.dataset.hzShow) setShow(t.dataset.hzShow);
  else if (t.dataset.view) {
    for (const b of $$(".hz [data-view]")) b.setAttribute("aria-pressed", String(b.dataset.view === t.dataset.view));
  } else if (t.dataset.jump) {
    // Show the section's group before the shared handler scrolls to it.
    const group = document.getElementById(t.dataset.jump)?.closest("[data-certainty]")?.dataset.certainty;
    if (group && horizonShow !== "all" && horizonShow !== group) setShow("all");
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
  $("#films-h").hidden = !home;
  for (const b of $$(".site-nav button, #open-settings")) {
    if (b.dataset.page === state.page) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  document.title = ({ films: "Films", favourites: "Favourites", horizon: "On the horizon", settings: "Settings" })[state.page] + " – Showtime";
  if (state.page === "settings") return;
  if (state.page === "favourites") {
    $("#result-count").hidden = true;
    return renderFavourites();
  }
  if (state.page === "horizon") {
    const retry = state.horizon?.partial || state.horizon?.error || state.horizon?.scheduleUnavailable || state.horizon?.scheduleStale;
    if (state.data.discovery && (!state.horizon || Date.now() - state.horizon.at > (retry ? 1 : 12) * 3600_000)) return explore("horizon");
    el.innerHTML = discoveryResults(false);
    if (state.data.discovery) {
      for (const card of $$("[data-programme]:not([data-local])", el)) artObserver.observe(card);
    }
    updateFades();
    return;
  }
  const films = listed();
  queueSearch(search ? films.length : 1);
  const result = $("#result-count");
  // A search says its count in the heading; the live region still announces it.
  result.hidden = !filtered;
  result.classList.toggle("sr-only", search);
  result.textContent = filtered ? search ? `${plural(films.length, "film")} at ${state.data.cinema}` : plural(films.length, "re-release") : "";
  const extra = search && state.filter === "all" ? discoveryResults(true, films.length) : "";
  if (!films.length && search) {
    // Arriving from a Horizon "Find" usually lands here: say so plainly and let TMDB answer.
    el.innerHTML = `<p class="search-none">Nothing at ${esc(state.data.cinema)} matches “${esc(state.q.trim())}” yet.</p>` + extra;
    return;
  }
  if (!films.length) {
    const msg = state.filter === "rere"
        ? "No re-releases announced right now. They usually appear a few weeks before they open."
        : "Nothing announced yet. ODEON adds films a few weeks to months ahead.";
    el.innerHTML = `<div class="empty-list"><p>${msg}</p>${filtered ? '<button class="btn" data-page="films">Clear search and filters</button>' : ""}</div>` + extra;
    return;
  }
  const now = !filtered && state.period === "now";
  // Re-releases mix both modes: what's showing leads, then the rest by month.
  const showing = filtered && !search ? films.filter(isShowing).sort(leavingFirst) : [];
  const groups = now || search ? new Map([["results", films]])
    : new Map([...(showing.length ? [["now", showing]] : []), ...releaseGroups(films.filter((f) => !showing.includes(f)))]);
  const listings = [...groups].map(([ym, list]) => {
    const title = search ? `Results for “${esc(state.q.trim())}”` : now || ym === "now" ? "Showing now" : monthTitle(ym);
    const sale = list.filter((f) => bookingState(f) === "sale").length;
    return `<section class="month-group" aria-labelledby="m-${esc(ym)}">
      <div class="month-head${now ? " sr-only" : ""}"><h2 id="m-${esc(ym)}">${title}</h2>
        <span>${plural(list.length, "film")}${sale ? `, ${sale} on sale` : ""}</span>
      </div>
      <ol class="catalogue">${list.map((f) => filmRow(f)).join("")}</ol>
    </section>`;
  }).join("");
  el.innerHTML = listings + extra;
  updateFades();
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
  // The sub line is the one place the film page states its key date.
  const today = todayIso();
  if (f.status === "bookable") {
    const range =
      f.firstDate && f.lastDate && f.firstDate !== f.lastDate
        ? `Screenings ${dayMonth(f.firstDate)} – ${dayMonth(f.lastDate)}`
        : f.firstDate
          ? `Screening ${longDay(f.firstDate)}`
          : "";
    return bookingState(f) === "sale"
      ? { tone: "sale", label: STATE_LABEL.sale, sub: range }
      : { tone: "now", label: STATE_LABEL.now, sub: range };
  }
  if (f.status === "following") {
    const cached = f.distribution && state.data.scheduleStatus === "stale" ? " (cached)" : "";
    if (f.distribution || f.ukDate) return { tone: "track", label: STATE_LABEL.track, sub: `UK cinema date ${discoveryDate(f)}${cached}` };
    if (f.anniversary) {
      return { tone: "track", label: "Speculative", sub: `${f.anniversary} years in ${fmt(f.anniversaryDate, { month: "long", year: "numeric" })}, nothing announced` };
    }
    return { tone: "track", label: STATE_LABEL.track, sub: f.watched ? "Starred for future ODEON screenings" : "No current ODEON listing" };
  }
  const day = f.releaseDate.slice(0, 10);
  return day > today
    ? { tone: "await", label: STATE_LABEL.await, sub: `${shortDay(day)}, ${daysAway(day)}` }
    : { tone: "await", label: "Awaiting times", sub: `Released ${dayMonth(day)}, no screenings here yet` };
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

const statusBadge = (st) => `<span class="st st-${st.tone}"><i aria-hidden="true"></i>${st.label}</span>`;

// The film page's poster, or a typeset tile where neither ODEON nor TMDB has one.
function filmArt(f) {
  const { src, backup } = posterSources(f, phone.matches ? 128 : 300);
  if (!src) return `<span class="fd-art fd-art-none" aria-hidden="true"><span>No artwork yet</span><b>${esc(displayTitle(f.title))}</b></span>`;
  return `<img class="poster fd-art" src="${esc(src)}" alt="" decoding="async" data-initial="${esc(initial(f))}"${backup}>`;
}
const artSrc = (f) => f.poster || (f.tmdbPoster && `https://image.tmdb.org/t/p/w342${f.tmdbPoster}`) || "";

function calendarButton(showing = false) {
  const label = showing ? "Add to calendar" : "Add release date to calendar";
  return `<button type="button" data-calendar class="btn fd-calendar" aria-label="${label}" title="${label}">
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-9 3v5m-2.5-2.5h5"/></svg>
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
  const bg = artSrc(f);
  const year = f.reRelease && f.originalYear ? ` <span class="fd-year">${esc(f.originalYear)}</span>` : "";
  const metaLine = meta(f, 22, [f.event && "Event"]);
  const kicker = following ? "On the horizon" : esc(data.cinema);
  const reKick = f.reRelease ? `<p class="fd-kick">${f.distribution?.age ? ordinal(f.distribution.age) + " anniversary" : "Re-release"}</p>` : "";
  const synOpen = $("#d-syn")?.dataset.open === "true" && $("#d-syn")?.dataset.key === f.key;

  // Starring is the one alert control the backend has; it's the main next step until a film is bookable.
  const star = `<button type="button" class="btn${!f.watched && !bookable ? " btn-p" : ""}" data-star="${esc(f.key)}" aria-pressed="${Boolean(f.watched)}">${icon("star")}${
    f.watched ? "Starred" : bookable ? "Star" : "Star and alert me"
  }</button>`;
  const trailer = f.trailer
    ? `<a class="btn fd-only-m" href="${esc(f.trailer)}" target="_blank" rel="noopener">${icon("play")}Trailer</a>`
    : "";
  const page = !bookable
    ? `<a class="btn btn-g" href="${esc(f.url)}" target="_blank" rel="noopener">${following ? "TMDB" : "ODEON"} page${icon("arrow")}</a>`
    : "";

  // Facts the header doesn't already state.
  const facts = [];
  if (f.reRelease && f.originalYear) facts.push(["Original release", esc(f.originalYear)]);
  if (f.distribution) facts.push(["Distributor", esc(f.distribution.distributor)]);
  if (!f.runtime) facts.push(["Running time", "To be confirmed"]);
  if (f.distribution) facts.push(["Source", scheduleLink]);

  const alertLine = f.watched
    ? `${icon("star", "fd-star-on")}Starred. Discord will ping you when tickets go on sale.`
    : "Star it and Discord will ping you the moment tickets go on sale.";
  let section = "";
  if (bookable) {
    section = `<section class="fd-section fd-showtimes" aria-labelledby="d-times-h">
      <h2 id="d-times-h" class="fd-h2">Showtimes</h2>
      <div id="d-times"></div>
      <div id="booking" class="fd-bookbar"></div>
    </section>`;
  } else if (!following) {
    section = `<section class="fd-section" aria-labelledby="d-wait-h"><div class="fd-panel">
      <h2 id="d-wait-h" class="fd-h2">${st.label === STATE_LABEL.await ? "Tickets aren’t on sale yet" : "No screenings here yet"}</h2>
      <p class="fd-panel-p">ODEON hasn’t listed any showtimes for it at ${esc(data.cinema)} yet.</p>
      <p class="fd-alert-line">${alertLine}</p>
      ${f.releaseDate.slice(0, 10) >= todayIso() ? calendarButton() : ""}
      ${data.checkedAt ? `<p class="fd-label">Last checked ${clock(data.checkedAt)}${data.nextCheckAt ? `, next ${clock(data.nextCheckAt)}` : ""}</p>` : ""}
    </div></section>`;
  } else {
    const title = f.distribution || f.ukDate ? "Coming to UK cinemas" : speculative ? `A possible ${ordinal(f.anniversary)} anniversary return` : "Not listed yet";
    const why = f.distribution
      ? `${esc(f.distribution.distributor)} has dated it for UK &amp; Ireland cinemas. It isn’t listed at ${esc(data.cinema)} yet.`
      : f.ukDate
        ? `It has a UK cinema date. No local screenings are announced yet.`
        : speculative
          ? `A return to cinemas is unconfirmed.`
          : `There’s no current listing at ${esc(data.cinema)}.`;
    section = `<section class="fd-section" aria-labelledby="d-track-h"><div class="fd-panel">
      <h2 id="d-track-h" class="fd-h2">${title}</h2>
      <p class="fd-panel-p">${why}</p>
      ${hzRelease(f) >= todayIso() ? calendarButton() : ""}
      ${nearby ? `<p class="fd-panel-p">Same title listed at ${venueLinks(nearby.venues)}. Check the edition and times with the cinema.</p>` : ""}
      <p class="fd-alert-line">${f.watched ? `${icon("star", "fd-star-on")}Starred. Showtime checks for UK dates and local tickets.` : `Star it, and Showtime tells you if it comes to ${esc(data.cinema)}.`}</p>
    </div></section>`;
  }

  const about = f.synopsis || facts.length
    ? `<div class="fd-about">
          ${f.synopsis ? `<div class="fd-syn-wrap"><p id="d-syn" class="fd-syn" data-key="${esc(f.key)}" data-open="${synOpen}">${esc(f.synopsis)}</p><button type="button" class="fd-more" data-more aria-controls="d-syn" aria-expanded="${synOpen}" hidden>${synOpen ? "Less" : "More"}</button></div>` : ""}
          ${facts.length ? `<dl class="fd-facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>` : ""}
        </div>`
    : "";

  $("#d-body").innerHTML = `<div class="fd">
  <div class="fd-backdrop" aria-hidden="true">${bg ? `<img src="${esc(bg)}" alt="" decoding="async">` : ""}</div>
  <div class="fd-wrap">
    <button type="button" class="fd-back" data-close>${icon("chevron", "fd-chev")}Back</button>
    <div class="fd-grid">
      <div class="fd-poster${speculative ? " fd-spec" : ""}">${filmArt(f)}</div>
      <header class="fd-head">
        <p class="fd-where">${kicker}</p>
        ${reKick}
        <h1 id="d-title" class="fd-title">${titleHtml(f)}${year}</h1>
        ${metaLine ? `<p class="fd-meta fd-big">${metaLine}</p>` : ""}
        <p class="fd-status">${statusBadge(st)}${st.sub ? `<span class="fd-meta">${esc(st.sub)}</span>` : ""}${tagMark(f)}${lastTag(f)}</p>
        ${data.scores && f.tmdbId && !following ? `<div id="d-scores"></div>` : ""}
      </header>
      <div class="fd-actions">${star}${trailer}${page}${f.watched || markOf(f) ? `<div class="fd-marks">${markControls(f)}</div>` : ""}</div>
      ${f.trailer ? `<a class="fd-trailer fd-only-d" href="${esc(f.trailer)}" target="_blank" rel="noopener">
        <span class="fd-trailer-art">${bg ? `<img src="${esc(bg)}" alt="" decoding="async">` : ""}<span class="fd-play">${icon("play")}</span></span>
        <span class="fd-trailer-l">Watch the trailer${icon("arrow")}</span>
      </a>` : ""}
      <div class="fd-main">
        ${bookable ? section : ""}
        ${about}
        ${nearby && !following ? `<p class="fd-meta">Same title listed at ${venueLinks(nearby.venues)}. Check the edition and times with the cinema.</p>` : ""}
        ${bookable ? "" : section}
      </div>
    </div>
  </div>
</div>`;
  clampSynopsis();
  if (bookable) renderTimes(f);
  renderScores(f);
}

// Three lines, with More only when there is more.
function clampSynopsis() {
  const syn = $("#d-syn");
  const more = $("#details [data-more]");
  if (!syn || !more) return;
  if (syn.dataset.open === "true") return void (more.hidden = false);
  more.hidden = syn.scrollHeight <= syn.clientHeight + 1;
}

// ---------- review scores (details sheet) ----------

const SCORES_TTL_MS = 30 * 60_000;
// Each source in its own colours, the way a player app shows them. The marks fill whole
// pixels and are large enough for their lettering to read on an ordinary screen.
const SCORE_SOURCES = {
  imdb: { mark: "s-imdb", box: "0 0 38 20", cls: "h-5 w-[2.375rem]", name: "IMDb", show: (v) => v.toFixed(1), say: (v) => `${v.toFixed(1)} out of 10` },
  tomatoes: { mark: "s-tomatoes", box: "0 0 24 24", cls: "size-6", name: "Rotten Tomatoes critics", show: (v) => `${Math.round(v)}%`, say: (v) => `${Math.round(v)}%` },
  popcorn: { mark: "s-popcorn", box: "0 0 24 24", cls: "size-6", name: "Rotten Tomatoes audience", show: (v) => `${Math.round(v)}%`, say: (v) => `${Math.round(v)}%` },
  letterboxd: { mark: "s-letterboxd", box: "0 0 32 12", cls: "h-3 w-8", name: "Letterboxd", show: (v) => v.toFixed(1), say: (v) => `${v.toFixed(1)} out of 5` },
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
  if (state.detailsKey !== key) Object.assign(state, { timesDay: null, screening: null, timesAccess: false });
  state.detailsKey = key;
  state.timesShown = null;
  const cached = state.times.get(key);
  if (cached && !cached.loading && Date.now() - cached.at >= TIMES_TTL_MS) state.times.delete(key);
  renderDetails();
  const dlg = $("#details");
  if (!dlg.open) dlg.showModal();
  $("#d-body").scrollTop = 0;
  clampSynopsis(); // measured once the sheet is on screen
}

// ---------- showtimes (details sheet and next showings) ----------

const TIMES_TTL_MS = 3 * 60_000;
const FORMAT_ORDER = ["Dolby Cinema", "IMAX", "iSense", "Infinity Vision", "Laser", "Standard"];
const londonTime = (iso) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
const londonDay = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "Europe/London" });
function relDay(date) {
  const now = Date.now();
  return date === londonDay(now) ? "Today" : date === londonDay(now + 86_400_000) ? "Tomorrow" : shortDay(date);
}

// Monochrome format marks: the Dolby and IMAX logos; other formats as a small uppercase tag.
const MARK_SVG = {
  "Dolby Cinema": ["f-dolby", "0 0 1484 378", "h-[0.75rem]"], // the outer box is always 0 0 w h
  IMAX: ["f-imax", "0 0 979 190", "h-[0.625rem]"],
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

// A refresh keeps the last times on screen until the new ones arrive.
async function loadTimes(f) {
  const hit = state.times.get(f.key);
  if (hit && (hit.loading || Date.now() - hit.at < TIMES_TTL_MS)) return;
  state.times.set(f.key, { ...hit, loading: true, at: hit?.at ?? Date.now() });
  let next;
  try {
    const r = await fetch(`/api/showtimes?key=${encodeURIComponent(f.key)}`, { cache: "no-store" });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
    next = { data: body, at: Date.now() };
  } catch (err) {
    next = hit?.data ? { data: hit.data, at: Date.now() - TIMES_TTL_MS + 30_000 } : { error: err.message, at: 0 };
  }
  state.times.set(f.key, next);
  timesChanged(f.key);
}
const timesPending = (hit) => !hit || (hit.loading && !hit.data && !hit.error);

// Times or seats arrived: redraw what shows them, without moving focus or the page.
function timesChanged(key, { seatsOnly = false } = {}) {
  const f = film(key);
  if (!f) return;
  if ($("#details").open && state.detailsKey === key) renderTimes(f, { seatsOnly });
  for (const host of $$(`[data-next="${CSS.escape(key)}"]`)) {
    if (host.contains(document.activeElement)) continue;
    const html = nextInner(f);
    if (host.dataset.sig === html) continue;
    host.dataset.sig = html;
    host.innerHTML = html;
    settleBars(host);
  }
}

// How a showing is selling, in words. Amber once under 20 seats or 88% sold.
function availability(s) {
  if (Date.parse(s.startsAt) <= Date.now()) return { text: "Started", off: true };
  const a = seatState(s);
  if (a.off || a.text) return a;
  const pending = !state.seats.get(s.id) || state.seats.get(s.id).loading;
  return { text: pending ? "Checking seats" : "", pending };
}

const SEATS_TTL_MS = 2 * 60_000;
const SEATS_RETRY_MS = 30_000;
const SEAT_BATCH = 3; // as many as the server asks ODEON for at once
const seatsStale = ({ id, bookUrl, soldOut }) => {
  const hit = state.seats.get(id);
  return Boolean(bookUrl) && !soldOut && (!hit || (!hit.loading && Date.now() - hit.at > SEATS_TTL_MS));
};

// Small batches in page order, drawn as each arrives, so the first times fill in first.
// `wanted` drops the batches still to come once nobody is looking at them.
async function loadSeats(showings, key, wanted = () => true) {
  const ids = showings.filter(seatsStale).map((s) => s.id);
  if (!ids.length) return;
  for (const id of ids) state.seats.set(id, { v: state.seats.get(id)?.v, loading: true, at: Date.now() });
  const batches = [];
  for (let i = 0; i < ids.length; i += SEAT_BATCH) batches.push(ids.slice(i, i + SEAT_BATCH));
  let dropped = false;
  const worker = async () => {
    for (let batch; (batch = batches.shift()); ) {
      if (!wanted()) {
        dropped = true;
        for (const id of batch) state.seats.set(id, { v: state.seats.get(id)?.v, at: 0 });
        continue;
      }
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
      timesChanged(key, { seatsOnly: true });
    }
  };
  // Two at a time keeps the next batch waiting at the server, so ODEON's slots stay busy.
  await Promise.all([worker(), worker()]);
  if (dropped) timesChanged(key, { seatsOnly: true }); // the starred list may still want them
}

// The open film's chosen day goes first. Counts that failed are tried again while it stays open.
let openSeats = Promise.resolve();
let seatRetry = null;
function loadOpenSeats(showings, key, tries = 3) {
  clearTimeout(seatRetry);
  const day = state.timesDay;
  const wanted = () => state.detailsKey === key && state.timesDay === day;
  openSeats = loadSeats(showings, key, wanted).then(() => {
    if (!wanted() || tries <= 1 || !showings.some((s) => s.bookUrl && !s.soldOut && !state.seats.get(s.id)?.v)) return;
    clearTimeout(seatRetry);
    seatRetry = setTimeout(() => {
      if (wanted()) loadOpenSeats(showings, key, tries - 1);
    }, SEATS_RETRY_MS + 1000);
  });
}

// Starred films' next showings load one film at a time, after the open film's.
let seatLine = Promise.resolve();
const inSeatLine = new Set();
function queueSeats(showings, key) {
  if (inSeatLine.has(key) || !showings.some(seatsStale)) return;
  inSeatLine.add(key);
  seatLine = seatLine
    .then(() => openSeats)
    .then(() => {
      inSeatLine.delete(key);
      return loadSeats(showings, key);
    })
    .catch(() => {});
}

// Seat meters grow from empty the first time they appear, then hold still on later renders.
function settleBars(root = document) {
  for (const el of $$(".seat-meter i[data-pct]", root)) {
    const id = el.closest("[data-sid]")?.dataset.sid;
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

// The format is said once per group, so a tile is the time, its end, the meter and seats.
function showtimeTile(s, day, common, active) {
  const time = londonTime(s.startsAt);
  const end = s.endsAt ? londonTime(s.endsAt) : "";
  const a = availability(s);
  const tags = [...s.kinds, ...s.features.filter((x) => FEATURES[x] && !common.has(x)).map((x) => FEATURES[x][1])];
  const on = !a.off && state.screening === s.id;
  const cls = ["fd-time", a.few && "low", a.off && "out", on && "on"].filter(Boolean).join(" ");
  const pct = a.text === "Started" ? null : s.soldOut ? 100 : s.seat?.pct;
  const label = [`${time}${end ? `, until ${end}` : ""}`, s.format, a.text, ...tags, s.screen, day].filter(Boolean);
  return `<li data-sid="${esc(s.id)}"><button type="button" class="${cls}" data-showtime="${esc(s.id)}" aria-pressed="${on}" aria-label="${esc(label.join(", "))}"${a.off ? ' aria-disabled="true"' : ""} tabindex="${s.id === active ? 0 : -1}">
  <span class="fd-s">${time}</span>
  ${end ? `<span class="fd-e">until ${end}</span>` : ""}
  ${meter(pct, a.pending)}
  <span class="fd-a">${a.text || "&nbsp;"}</span>
  ${tags.length ? `<span class="fd-tags">${tags.map((t) => `<span>${esc(t)}</span>`).join("")}</span>` : ""}
</button></li>`;
}

// The bar's words live in a polite live region that persists, so a pick is announced once.
function updateBooking(f, selected, fallback = false) {
  const booking = $("#booking");
  if (!booking) return;
  if (!$(".fd-bk-tx", booking)) booking.innerHTML = `<div class="fd-bk-tx" aria-live="polite"></div><div class="fd-bk-cta"></div>`;
  const focus = booking.contains(document.activeElement) && (document.activeElement.hasAttribute("data-calendar") ? "[data-calendar]" : "a");
  const arrow = icon("arrow");
  let title, sub, cta;
  if (selected) {
    const a = availability(selected);
    title = `${esc(relDay(state.timesDay))} ${londonTime(selected.startsAt)}, ${esc(selected.format)}`;
    sub = [selected.endsAt && `Until ${londonTime(selected.endsAt)}`, a.text && (a.few ? `<span class="fd-few">${esc(a.text)}</span>` : esc(a.text)), selected.screen && esc(selected.screen)]
      .filter(Boolean)
      .join(GAP);
    cta = `${calendarButton(true)}<a class="btn btn-p" href="${esc(selected.bookUrl)}" target="_blank" rel="noopener">Book at ODEON${arrow}</a>`;
  } else if (fallback) {
    title = "Book on ODEON";
    sub = "Every showing and seat on ODEON’s site";
    cta = `<a class="btn btn-p" href="${esc(f.url)}" target="_blank" rel="noopener">View on ODEON${arrow}</a>`;
  } else {
    title = "Choose a time";
    sub = "Then pick seats on ODEON";
    cta = `<button type="button" class="btn btn-p" disabled>Book at ODEON${arrow}</button>`;
  }
  const words = `<span class="fd-bk-t">${title}</span><span class="fd-bk-s">${sub}</span>`;
  const tx = $(".fd-bk-tx", booking);
  if (tx.dataset.sig !== words) {
    tx.dataset.sig = words;
    tx.innerHTML = words;
  }
  const box = $(".fd-bk-cta", booking);
  if (box.dataset.sig !== cta) {
    box.dataset.sig = cta;
    box.innerHTML = cta;
    if (focus) $(focus, booking)?.focus({ preventScroll: true });
  }
}

function timesFocus() {
  const focused = document.activeElement;
  if (!$("#d-times")?.contains(focused)) return null;
  for (const attr of ["data-showtime", "data-times-day", "data-times-access", "data-action"]) {
    if (focused.hasAttribute(attr)) return `[${attr}="${CSS.escape(focused.getAttribute(attr))}"]`;
  }
  return null;
}

// Seat counts arriving change only the tiles they belong to, so a tap or a loading bar
// isn't interrupted. False when the times on screen aren't the ones drawn.
function patchTiles(el, html) {
  const next = document.createElement("template");
  next.innerHTML = html;
  const old = $$("#d-times-list [data-sid]", el);
  const fresh = $$("[data-sid]", next.content);
  if (!old.length || old.length !== fresh.length || old.some((li, i) => li.dataset.sid !== fresh[i].dataset.sid)) return false;
  const bare = (li) => li.innerHTML.replace(/ style="[^"]*"/g, ""); // settleBars sets widths inline
  for (const [i, li] of old.entries()) {
    if (bare(li) === bare(fresh[i])) continue;
    const button = li.firstElementChild;
    const from = fresh[i].firstElementChild;
    for (const name of button.getAttributeNames()) if (!from.hasAttribute(name)) button.removeAttribute(name);
    for (const name of from.getAttributeNames()) button.setAttribute(name, from.getAttribute(name));
    button.innerHTML = from.innerHTML;
    settleBars(li);
  }
  return true;
}

function renderTimes(f, { seatsOnly = false } = {}) {
  const el = $("#d-times");
  if (!el) return;
  const focusSel = timesFocus();
  const hit = state.times.get(f.key);
  if (timesPending(hit)) {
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
      ? `<div class="fd-err" role="alert"><p>Couldn’t load times: ${esc(hit.error)}.</p><button type="button" class="btn btn-sm" data-action="retry-times">Try again</button></div>`
      : `<p class="fd-meta">No more showings listed today or later.</p>`;
    return;
  }
  const { days, more } = hit.data;
  const day = days.find((d) => d.date === state.timesDay) ?? days[0];
  state.timesDay = day.date;
  const now = Date.now();
  const today = londonDay(now);
  // New dates are said once, above the tabs, rather than on every tab they touch.
  const fresh = (f.freshDates ?? []).filter((d) => d >= today && days.some((x) => x.date === d)).sort()[0];
  const dates = `${fresh ? `<p class="fd-newline">${tagNew()}<span>Dates added from ${esc(shortDay(fresh))}</span></p>` : ""}
    <div class="fd-days" role="tablist" aria-label="Date" data-scroller>${days
    .map((d) => {
      const left = d.showtimes.filter((s) => Date.parse(s.startsAt) > now).length;
      const count = d.date === today ? `${left} left` : plural(d.showtimes.length, "time");
      const sel = d === day;
      return `<button type="button" role="tab" id="d-day-${esc(d.date)}" class="fd-day" data-times-day="${esc(d.date)}" aria-selected="${sel}" aria-controls="d-times-list" tabindex="${sel ? 0 : -1}">
      <span class="l">${esc(relDay(d.date))}</span><span class="n">${count}</span>
    </button>`;
    })
    .join("")}</div>`;

  const every = day.showtimes;
  const common = new Set(Object.keys(FEATURES).filter((x) => every.every((s) => s.features.includes(x))));
  const anyAccess = days.some((d) => d.showtimes.some(accessible));
  const allAccess = days.every((d) => d.showtimes.every(accessible));
  const offerAccess = anyAccess && !allAccess;
  if (!offerAccess) state.timesAccess = false;
  const showings = every
    .filter((s) => !state.timesAccess || accessible(s))
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const visible = showings.map((s) => withAvailability(s, state.seats.get(s.id)?.v));
  const selected = visible.find((s) => s.id === state.screening && !availability(s).off);
  if (!selected) state.screening = null;
  updateBooking(f, selected, !visible.some((s) => !availability(s).off) && !state.timesAccess);

  // One row per format: its mark once, then the times.
  const formats = [...new Set(visible.map((s) => s.format))].sort((a, b) => FORMAT_ORDER.indexOf(a) - FORMAT_ORDER.indexOf(b));
  const active = selected?.id ?? visible.find((s) => !availability(s).off)?.id ?? visible[0]?.id;
  const groups = formats.map((fm) => {
    const list = visible.filter((s) => s.format === fm);
    return `<div class="fd-fmt" role="group" aria-label="${esc(fm)}">
      <p class="fd-fmt-h">${formatMark(fm)}<span class="fd-meta">${plural(list.length, "showing")}</span></p>
      <ul class="fd-times">${list.map((s) => showtimeTile(s, longDay(day.date), common, active)).join("")}</ul>
    </div>`;
  }).join("");
  if (seatsOnly && patchTiles(el, groups)) return;
  const access = offerAccess
    ? `<button type="button" class="btn btn-sm fd-chip" data-times-access="toggle" aria-pressed="${!!state.timesAccess}">${icon("captions")}Accessible screenings</button>`
    : "";
  const always = common.size
    ? `<p class="fd-every"><span>Every showing:</span>${[...common]
        .map((x) => `<span>${icon(FEATURES[x][0])}${FEATURES[x][1]}</span>`)
        .join("")}</p>`
    : "";
  const oldScroll = $(".fd-days", el)?.scrollLeft ?? 0;
  el.innerHTML = `${dates}<div class="${enter}">
    ${access || always ? `<div class="fd-filters">${access}${always}</div>` : ""}
    <div id="d-times-list" role="tabpanel" aria-labelledby="d-day-${esc(day.date)}">
      ${visible.length
        ? groups
        : `<p class="fd-meta">${state.timesAccess ? "No accessible screenings this day. Try another date." : "No showings this day."}</p>`}
    </div>
    <p class="fd-label fd-note">The bar shows how full a showing is. Amber means fewer than 20 seats left.${offerAccess ? " Subtitled, audio-described and relaxed showings count as accessible." : ""}</p>
    ${more ? `<a class="fd-link" href="${esc(f.url)}" target="_blank" rel="noopener">Later dates on ODEON${icon("arrow")}</a>` : ""}
  </div>`;
  const strip = $(".fd-days", el);
  strip.scrollLeft = oldScroll;
  const current = $('[aria-selected="true"]', strip);
  if (current.offsetLeft < strip.scrollLeft || current.offsetLeft + current.offsetWidth > strip.scrollLeft + strip.clientWidth) {
    strip.scrollLeft = current.offsetLeft - (strip.clientWidth - current.offsetWidth) / 2;
  }
  settleBars(el);
  updateFades();
  if (focusSel) $(`#d-times ${focusSel}`)?.focus({ preventScroll: true });
  if (!seatsOnly) loadOpenSeats(showings, f.key);
}

// The film page's own controls. Day and showtime clicks go through the document handler.
$("#details").addEventListener("click", (e) => {
  const more = e.target.closest("[data-more]");
  if (more) {
    const syn = $("#d-syn");
    const open = syn.dataset.open !== "true";
    syn.dataset.open = String(open);
    more.setAttribute("aria-expanded", String(open));
    more.textContent = open ? "Less" : "More";
    return;
  }
  const t = e.target.closest("[data-times-access]");
  if (!t || !state.detailsKey) return;
  state.timesAccess = !state.timesAccess;
  state.screening = null;
  renderTimes(film(state.detailsKey));
});
// Date tabs: arrow keys, Home and End move between days, as tabs do. The times are one tab
// stop: arrows move between them, so Book is a couple of Tabs from the chosen time.
$("#details").addEventListener("keydown", (e) => {
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
  const tab = e.target.closest?.("[data-times-day]");
  const time = e.target.closest?.("[data-showtime]");
  if (tab) {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") return;
    const tabs = $$("#d-times [data-times-day]");
    const i = tabs.indexOf(tab);
    const next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (next < 0 || next >= tabs.length || next === i) return;
    e.preventDefault();
    state.timesDay = tabs[next].dataset.timesDay;
    renderTimes(film(state.detailsKey));
    $(`#d-times [data-times-day="${CSS.escape(state.timesDay)}"]`)?.focus();
  } else if (time) {
    const all = $$("#d-times [data-showtime]");
    const i = all.indexOf(time);
    const step = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
    const next = e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : Math.min(all.length - 1, Math.max(0, i + step));
    e.preventDefault();
    if (next === i) return;
    for (const b of all) b.tabIndex = -1;
    all[next].tabIndex = 0;
    all[next].focus();
  }
});

// ---------- settings sheet ----------

function renderSettings() {
  const d = state.data;
  if (!d) return;
  $("#s-alertAll").checked = d.alertAll;
  $("#uk-alert-setting").hidden = !d.discovery;
  $("#s-ukAlerts").checked = d.ukAlerts !== false;
  $("#s-showEvents").checked = d.showEvents;
  $("#s-showIndian").checked = d.showIndian !== false;
  const rere = { on: "On (TMDB)", degraded: "TMDB isn't answering; retrying next check", off: "Off (no TMDB_API_KEY set)" }[d.reReleases];
  const rows = [
    ["Last check", d.checkedAt ? clock(d.checkedAt) : "Not yet"],
    ["Next check", d.nextCheckAt ? clock(d.nextCheckAt) : "Soon"],
    ["Re-releases", rere],
    d.scheduleStatus && ["Distributor schedule", { current: "Current", stale: "Using cached dates", unavailable: "Temporarily unavailable" }[d.scheduleStatus]],
    d.lastError && ["Problem", `<span class="text-error">${esc(d.lastError)}</span>`],
    deliveryProblem(d.deliveryError) && ["Discord", `<span class="text-error">${esc(d.deliveryError.message || deliveryProblem(d.deliveryError))}</span>`],
  ].filter(Boolean);
  $("#s-status").innerHTML = rows
    .map(([k, v]) => `<dt class="text-base-content/70">${k}</dt><dd class="min-w-0 break-words tabular-nums">${v}</dd>`)
    .join("");
}

async function saveSetting(name, value, input) {
  const before = state.data[name];
  state.data[name] = value;
  if (name.startsWith("show")) keepPlace(renderTimeline);
  try {
    await post("/api/settings", { [name]: value });
  } catch (err) {
    state.data[name] = before;
    input.checked = before;
    if (name.startsWith("show")) keepPlace(renderTimeline);
    toast(`Couldn't save that: ${esc(err.message)}`, "error");
  }
}

// ---------- toasts ----------

// The popover shows toasts above any open sheet; #live, which never leaves the page, announces them.
function announce(text) {
  const live = $("#live");
  live.textContent = "";
  requestAnimationFrame(() => (live.textContent = text));
}

const TONES = { "": "alert bg-neutral text-neutral-content border-0", error: "alert alert-error" };
function toast(html, tone = "", { action = false } = {}) {
  const el = document.createElement("div");
  el.className = `${TONES[tone]} toast-item text-sm shadow-lg transition-opacity duration-200`;
  el.innerHTML = `<span>${html}</span>${action ? `<button type="button" class="toast-x" data-dismiss aria-label="Dismiss">${icon("x")}</button>` : ""}`;
  const box = $("#toasts");
  while (box.children.length >= 2) box.firstElementChild.remove();
  box.append(el);
  announce(el.textContent);
  // Re-showing moves the popover to the top of the stack, above any open dialog.
  if (box.matches(":popover-open")) box.hidePopover();
  box.showPopover();
  // A toast with an action stays at least ten seconds, and waits while pointed at or focused.
  let left = action ? 10_000 : tone === "error" ? 6000 : 4000;
  let started = 0;
  let timer = null;
  const holds = new Set();
  const run = () => {
    started = Date.now();
    timer = setTimeout(dismiss, left);
  };
  const hold = (why) => {
    if (!holds.size) {
      clearTimeout(timer);
      left = Math.max(2000, left - (Date.now() - started));
    }
    holds.add(why);
  };
  const release = (why) => {
    holds.delete(why);
    if (!holds.size && el.isConnected) run();
  };
  function dismiss() {
    clearTimeout(timer);
    el.classList.add("opacity-0");
    setTimeout(() => {
      el.remove();
      if (!box.children.length && box.matches(":popover-open")) box.hidePopover();
    }, 220);
  }
  el.dismiss = dismiss;
  el.addEventListener("pointerenter", () => hold("pointer"));
  el.addEventListener("pointerleave", () => release("pointer"));
  el.addEventListener("focusin", () => hold("focus"));
  el.addEventListener("focusout", (e) => !el.contains(e.relatedTarget) && release("focus"));
  run();
}

// ---------- starring ----------

// Films unstarred this session, so Undo can restore one the server no longer lists.
const unstarred = new Map();

function toastUnstarred(f) {
  toast(`Unstarred ${esc(f.title)}${GAP}<button type="button" class="link font-semibold" data-star="${esc(f.key)}" data-to="on">Undo</button>`, "", { action: true });
}

async function setWatched(key, watched, trigger) {
  const f = film(key);
  if (!f || state.saving.has(key)) return;
  const undo = trigger.closest("#toasts .alert");
  state.saving.add(key);
  if (f.status === "following") {
    trigger.disabled = true;
    try {
      await post("/api/watch", { key, watched });
      if (!watched) {
        unstarred.set(key, { ...f, watched: false });
        toastUnstarred(f);
      } else if (undo) undo.dismiss?.();
      else toast("Starred. Showtime checks for UK dates and local tickets.");
      await load();
    } catch (err) {
      toast(`Couldn't save the star: ${esc(err.message)}`, "error");
    } finally {
      state.saving.delete(key);
      trigger.disabled = false;
    }
    return;
  }
  const apply = (on) => {
    f.watched = on;
    for (const b of $$(`[data-star="${CSS.escape(key)}"]`)) b.setAttribute("aria-pressed", String(on));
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
    if (f.status === "bookable") {
      toast(`Starred. It’ll be in weekly times messages.${GAP}<a class="link font-semibold" href="${esc(f.url)}" target="_blank" rel="noopener">Book now</a>`, "", { action: true });
    } else toast("Starred. Discord will ping you when it’s bookable.");
  }
  try {
    await post("/api/watch", { key, watched });
    if (undo) undo.dismiss?.();
    else if (!watched) toastUnstarred(f);
  } catch (err) {
    apply(!watched);
    toast(`Couldn't save the star: ${esc(err.message)}`, "error");
  } finally {
    state.saving.delete(key);
  }
}

// ---------- Booked ----------

const MARK_DONE = {
  booked: (f) => `Marked ${esc(f.title)} booked. No final-week reminder for it.`,
  "": (f) => `Cleared the mark on ${esc(f.title)}.`,
};

// Optimistic, like starring: the page changes at once and goes back if the server refuses.
async function setMark(key, to, trigger) {
  const f = film(key);
  if (!f || state.marking.has(key)) return;
  const before = f.mark ?? null;
  const next = to ? { key, state: to, at: new Date().toISOString() } : null;
  if ((before?.state ?? "") === (to ?? "")) return;
  const undo = trigger.closest("#toasts .alert");
  const fromMenu = trigger.closest(".fv-pop");
  state.marking.add(key);
  const apply = (mark) => {
    f.mark = mark;
    keepPlace(() => {
      renderRail();
      if (state.page === "favourites") renderFavourites();
      else if (state.page === "films") renderTimeline();
    }, fromMenu ? null : trigger);
    if ($("#details").open && state.detailsKey === key) {
      const focusIn = $("#d-body").contains(document.activeElement) || trigger.closest("#d-body");
      renderDetails();
      if (focusIn) $(`#d-body [data-mark-to="${mark?.state ?? before?.state ?? "booked"}"]`)?.focus({ preventScroll: true });
    } else if ((fromMenu || undo) && state.page === "favourites") {
      // The row may have moved into a collapsed group: follow it, or land on that group.
      const row = $$(`.fv-page .fv-title[data-open="${CSS.escape(key)}"]`).find((el) => !el.closest("details:not([open])"));
      const group = $(`.fv-page details:not([open]) .fv-title[data-open="${CSS.escape(key)}"]`)?.closest("details").querySelector("summary");
      (row ?? group ?? $("#main"))?.focus({ preventScroll: true });
    }
  };
  apply(next);
  try {
    await post("/api/mark", { key, state: to || null });
    if (undo) undo.dismiss?.();
    else {
      toast(`${MARK_DONE[to ?? ""](f)}${GAP}<button type="button" class="link font-semibold" data-mark="${esc(key)}" data-mark-to="${before?.state ?? ""}">Undo</button>`, "", { action: true });
    }
  } catch (err) {
    apply(before);
    toast(`Couldn't save that: ${esc(err.message)}`, "error");
  } finally {
    state.marking.delete(key);
  }
}

// One row menu open at a time; Escape or a click elsewhere closes it.
function closeMenus(except = null) {
  for (const button of $$('[data-menu][aria-expanded="true"]')) {
    if (button === except) continue;
    button.setAttribute("aria-expanded", "false");
    const pop = document.getElementById(button.dataset.menu);
    if (pop) pop.hidden = true;
  }
}
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const open = $('[data-menu][aria-expanded="true"]');
  if (!open) return;
  e.preventDefault();
  e.stopPropagation();
  closeMenus();
  open.focus();
}, true);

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
const BAR = { light: "#fbfcfe", dark: "#14181c", black: "#000000" };
function applyPreferences() {
  const { theme, density, reduce, view } = preferences;
  const light = theme === "light" || (theme === "system" && systemLight.matches);
  const root = document.documentElement;
  root.dataset.theme = light ? "guide-light" : "guide-dark";
  root.classList.toggle("black", theme === "black");
  root.classList.toggle("reduce", reduce);
  root.dataset.density = density;
  // Two theme-color tags follow the system; a chosen theme sets both.
  for (const meta of $$('meta[name="theme-color"]')) {
    const system = meta.media.includes("light") ? BAR.light : BAR.dark;
    meta.content = theme === "system" ? system : BAR[theme] ?? BAR.dark;
  }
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

$("#export").addEventListener("click", () => {
  const data = favourites().map(({ title, key, tmdbId, originalYear, releaseDate, ukDate, mark }) =>
    ({ title, key, tmdbId, originalYear, releaseDate, ukDate, mark: mark?.state ?? null }));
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

// Strips that scroll sideways fade at whichever edge has more.
function updateFade(el) {
  const more = el.scrollWidth > el.clientWidth + 2;
  const start = more && el.scrollLeft > 2;
  const end = more && el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
  const value = [start && "start", end && "end"].filter(Boolean).join(" ");
  if ((el.dataset.fade ?? "") !== value) el.dataset.fade = value;
}
function updateFades() {
  for (const el of $$("[data-scroller]")) updateFade(el);
}
document.addEventListener("scroll", (e) => e.target.matches?.("[data-scroller]") && updateFade(e.target), true);
window.addEventListener("resize", updateFades);

function toggleSearch(open) {
  $("#toggle-search").setAttribute("aria-expanded", String(open));
  if (open) $("#q").focus();
}

// ---------- addresses ----------
// The hash holds the page, the Films period or search, and an open film, so a reload or
// Back and Forward return to the same view. Opening a film pushes an entry; closing it goes back.

const initialRoute = parseRoute(location.hash);
state.page = initialRoute.page;
state.period = initialRoute.period ?? preferences.start;
state.q = initialRoute.q;
$("#q").value = state.q;
$("#clear-q").classList.toggle("hidden", !state.q);
if (state.q) $("#toggle-search").setAttribute("aria-expanded", "true");
let closingFromHistory = false;

function currentRoute(filmKey = state.detailsKey) {
  const films = state.page === "films";
  return {
    page: state.page,
    period: films && !state.q.trim() && state.filter === "all" ? state.period : null,
    q: films ? state.q.trim() : "",
    film: filmKey ?? null,
  };
}
function writeRoute(mode, filmKey) {
  const hash = formatRoute(currentRoute(filmKey));
  if (location.hash === hash) return;
  const url = hash || location.pathname + location.search;
  if (mode === "push") history.pushState(filmKey ? { film: filmKey } : {}, "", url);
  else history.replaceState(history.state, "", url);
}

function goPage(page, push = true) {
  if (!PAGES.includes(page)) return;
  const changed = state.page !== page;
  state.page = page;
  state.filter = "all";
  state.search = null;
  state.q = $("#q").value = "";
  $("#clear-q").classList.add("hidden");
  toggleSearch(false);
  if (push) writeRoute(changed ? "push" : "replace", null);
  if (!state.data) return;
  renderFilter();
  renderRail();
  renderTimeline();
  window.scrollTo(0, 0);
  $(page === "settings" ? "#settings" : "#main").focus({ preventScroll: true });
}

function applyRoute(route) {
  if (route.page !== state.page || (!route.q && state.q)) goPage(route.page, false);
  if (route.page === "films" && state.data) {
    const period = route.period ?? state.period;
    if (route.q !== state.q.trim()) {
      $("#q").value = route.q;
      setQuery(route.q, false);
      if (route.q) toggleSearch(true);
    } else if (period !== state.period) {
      state.period = period;
      renderTimeline();
    }
  }
  if (route.film) {
    if (state.detailsKey !== route.film && film(route.film)) openDetails(route.film);
  } else if ($("#details").open) {
    closingFromHistory = true;
    $("#details").close();
  }
}
window.addEventListener("popstate", () => applyRoute(parseRoute(location.hash)));

function scrollListingsIntoView() {
  const main = $("#listings");
  const top = main.getBoundingClientRect().top + window.scrollY - stickyTop() - 16; // a little air above the heading
  if (window.scrollY > top) window.scrollTo({ top });
}

function selectPeriod(period) {
  if (!period || !state.data) return;
  state.period = period;
  writeRoute("replace", null);
  renderTimeline();
  scrollListingsIntoView();
}

function setQuery(q, write = true) {
  const before = state.q.trim();
  let moved = false;
  if (state.page !== "films" && q) {
    moved = true;
    state.page = "films";
    state.filter = "all";
    if (state.data) renderFilter();
  }
  if (state.q !== q) state.search = null;
  state.q = q;
  $("#clear-q").classList.toggle("hidden", !q);
  // Starting a search is a new place to go Back from; refining it isn't.
  if (write) writeRoute(moved || (!before && q.trim()) ? "push" : "replace", null);
  // Only after the address changes: the browser keeps this page's place for Back.
  if (moved) window.scrollTo(0, 0);

  if (!state.data) return;
  renderTimeline();
  scrollListingsIntoView();
}

document.addEventListener("click", (e) => {
  const t = e.target.closest("button, a");
  if (!t) {
    if (!e.target.closest?.(".fv-menu")) closeMenus();
    // A click on the dialog itself is a click on its backdrop.
    if (e.target instanceof HTMLDialogElement) e.target.close();
    return;
  }
  if (t.hasAttribute("data-skip")) {
    e.preventDefault();
    return $(state.page === "settings" ? "#settings" : "#main").focus();
  }
  if (t.hasAttribute("data-dismiss")) return t.closest(".alert")?.dismiss?.();
  if (!t.closest(".fv-menu")) closeMenus();
  if (t.dataset.menu) {
    const open = t.getAttribute("aria-expanded") !== "true";
    closeMenus(t);
    t.setAttribute("aria-expanded", String(open));
    document.getElementById(t.dataset.menu).hidden = !open;
    return;
  }
  if (t.dataset.mark) {
    // Pressing Mark booked on a booked film takes the mark off again, like a toggle.
    const to = t.getAttribute("aria-pressed") === "true" ? "" : t.dataset.markTo;
    return setMark(t.dataset.mark, to, t);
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
    if (!film(t.dataset.open)) return;
    const wasOpen = $("#details").open;
    openDetails(t.dataset.open);
    return writeRoute(wasOpen ? "replace" : "push", t.dataset.open);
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
    if (!heading) return;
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
    state.filter = state.filter === t.dataset.filter ? "all" : t.dataset.filter; // pressing it again clears it
    writeRoute("replace", null);
    renderFilter();
    renderTimeline();
    return scrollListingsIntoView();
  }
  if (t.dataset.action === "retry") return load();
  if (t.dataset.timesDay || t.dataset.showtime) {
    if (t.getAttribute("aria-disabled") === "true") return;
    if (t.dataset.timesDay) state.timesDay = t.dataset.timesDay;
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
// "/" jumps to search only from the page itself, never while a control has focus.
document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || $("#details").open) return;
  const at = document.activeElement;
  if (at && at !== document.body && !at.matches("#main, #listings, #settings")) return;
  e.preventDefault();
  toggleSearch(true);
});

$("#details").addEventListener("close", () => {
  if (closingFromHistory) closingFromHistory = false;
  else if (history.state?.film) history.back();
  else if (parseRoute(location.hash).film) writeRoute("replace", null);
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
$("#s-showIndian").addEventListener("change", (e) => saveSetting("showIndian", e.target.checked, e.target));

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
// Links that open a new tab say so to screen readers.
const NEW_TAB = " (opens in a new tab)";
function markNewTabs(root) {
  const links = root.matches('a[target="_blank"]') ? [root] : $$('a[target="_blank"]', root);
  for (const a of links) {
    if (a.hasAttribute("data-nt")) continue;
    a.setAttribute("data-nt", "");
    if (a.hasAttribute("aria-label")) a.setAttribute("aria-label", a.getAttribute("aria-label") + NEW_TAB);
    else a.insertAdjacentHTML("beforeend", `<span class="sr-only">${NEW_TAB}</span>`);
  }
}
document.addEventListener("load", (e) => e.target.classList?.remove("is-loading"), true);
new MutationObserver((records) => {
  for (const r of records) {
    for (const n of r.addedNodes) {
      if (n.nodeType !== 1) continue;
      settleImages(n);
      markNewTabs(n);
    }
  }
}).observe(document.body, { childList: true, subtree: true });

// A poster that fails to load becomes a plain placeholder of the same size.
document.addEventListener(
  "error",
  (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    img.classList.remove("is-loading");
    if (img.classList.contains("bbfc")) {
      // No symbol for this rating: the same-size chip with the rating as text.
      img.insertAdjacentHTML("afterend", certChip(img.alt));
      img.remove();
      return;
    }
    if (!img.classList.contains("poster")) {
      img.remove();
      return;
    }
    if (img.dataset.fallback) {
      // Try the other source before giving up.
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

// An ODEON original smaller than the page needs is swapped for TMDB's, now and in later
// renders. ODEON's stays as the fallback in case TMDB's doesn't load.
document.addEventListener(
  "load",
  (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.dataset.fallback?.includes("image.tmdb.org") || img.naturalWidth >= SMALL_POSTER) return;
    const small = img.src;
    smallPosters.add(posterId(small));
    img.src = img.dataset.fallback;
    img.dataset.fallback = small;
  },
  true,
);

// Keep release headings below both sticky rows as the toolbar wraps.
const stickyObserver = new ResizeObserver(() => {
  const style = document.documentElement.style;
  style.setProperty("--header-height", `${$("#searchbar").offsetHeight}px`);
  style.setProperty("--browse-tuck", `${browseTuck()}px`);
  style.setProperty("--sticky-top", `${stickyTop()}px`);
});
stickyObserver.observe($("#searchbar"));
stickyObserver.observe($("#browse"));
markNewTabs(document.body);

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && Date.now() - state.fetchedAt > 30_000) load();
});

load();
