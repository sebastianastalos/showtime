// Showtime watchlist page. Talks to /api/*, renders the listings guide.
// No framework: the page is small and the CSP allows only same-origin scripts.
import { PAGES, anniversaryOf, atCinemas, backdropUrls, calendarEvent, displayTitle, dueDate, favouriteGrid, formatRoute, lastShowing, nextShowings, parseRoute, posterUrls, sortFilms, withAvailability } from "./booking.js";
import { asGuest, readGuest, withMark, withStar, writeGuest } from "./guest.js";
import { morph, onScreen, popcorn, swell } from "./motion.js";

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const icon = (id, cls = "") => `<svg class="i-${id} ${cls}" aria-hidden="true"><use href="#i-${id}"/></svg>`;

const REFRESH_MS = 2 * 60_000;
const PENDING_RETRY_MS = 5_000;
const ERROR_RETRY_MS = 30_000;

const state = {
  data: null, // last /api/films body, with a guest's own choices in it
  listing: null, // the body as it came
  loadError: null,
  fetchedAt: 0,
  q: "",
  popular: false, // most popular first, instead of by date
  saving: new Set(), // film keys with a watch POST in flight
  marking: new Set(), // film keys with a mark POST in flight
  detailsKey: null,
  openedIn: null, // the zone of the page the open film was picked from
  times: new Map(), // film key -> {data|error|loading, at}
  seats: new Map(), // showtime id -> {v: {available, total} | null, at, loading?}
  timesDay: null,
  screening: null,
  timesShown: null, // film key whose times have faded in since the sheet opened
  barsShown: new Set(), // showtime ids whose fullness bar has already grown in
  scores: new Map(), // film key -> {ratings: [...], at} | {loading: true}
  page: "films",
  period: "upcoming",
  cinemas: null, // ids of the cinemas chosen in the filter, or null for all
  horizon: null, // films with a UK date, for Upcoming and Re-releases
  search: null,
  cinema: null, // the one open on the Cinemas page
  cinemaDay: null,
  programmes: new Map(), // "cinema|date" -> {data|error|loading, at}
};

// ---------- cinemas ----------

// The server lists cinemas only when there's more than ODEON; without them the page is ODEON's alone.
const several = () => Boolean(state.data?.cinemas);
const cinemaOf = (id) => state.data?.cinemas?.find((c) => c.id === id);
const chosenCinemas = () => {
  const ids = several() ? (state.cinemas ?? []).filter(cinemaOf) : [];
  return ids.length ? new Set(ids) : null;
};
// "at ODEON Example", or "at any of your cinemas".
const atYours = () => (several() ? "any of your cinemas" : state.data.cinema);
const cinemasOf = (f) => (state.data.cinemas ?? []).filter((c) => f.at?.[c.id]);

// A logo drawn in the text colour, so it reads in every theme. /cinemas.css holds its shape.
const logoOf = (c) => `<span class="cin-logo cin-${esc(c.id)}" role="img" aria-label="${esc(c.name)}"></span>`;
function cinemaMark(c) {
  if (!c.logo) return `<span class="cin-name">${esc(c.name)}</span>`;
  return c.wordmark ? logoOf(c) : `<span class="cin-logo cin-${esc(c.id)}" aria-hidden="true"></span><span class="cin-name">${esc(c.short)}</span>`;
}

// Where a card's film is on: one or two names, else the first and how many more.
function whereLine(f) {
  if (!several() || f.status === "following") return "";
  const list = cinemasOf(f);
  if (!list.length) return "ODEON";
  return list.length < 3 ? list.map((c) => c.short).join(", ") : `${list[0].short} + ${list.length - 1} more`;
}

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
const listedUntil = () => state.data?.films.reduce((max, f) => {
  const last = several() ? f.at?.odeon?.[1] : f.lastDate;
  return last > max ? last : max;
}, "") ?? "";
function lastTag(f) {
  // Only ODEON is known to list everything together, so a film on elsewhere isn't called last.
  if (several() && cinemasOf(f).some((c) => c.id !== "odeon")) return "";
  const last = lastShowing(f, todayIso(), listedUntil());
  if (!last) return "";
  const days = daysUntil(last);
  return `<span class="tag-last">Last showing ${days === 0 ? "today" : days === 1 ? "tomorrow" : esc(fmt(last, { weekday: "short" }))}</span>`;
}
// The next day a film shows: "Today", "Tomorrow", else "Sat 2 Jan".
const nextDay = (iso) => {
  const days = daysUntil(iso);
  return days <= 0 ? "Today" : days === 1 ? "Tomorrow" : shortDay(iso);
};
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// Booked is your own mark: a label and, for the owner, no final-week reminder.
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

// Only the owner's stars, marks and settings are on the server, and only theirs send alerts.
// A guest's stay in this browser.
const isOwner = () => state.data?.owner !== false;
const personal = (body) => (body.owner === false ? asGuest(body, readGuest(), [...(state.horizon?.returns ?? []), ...(state.horizon?.films ?? [])]) : body);

async function save(path, body, f) {
  if (!isOwner()) {
    const saved = readGuest();
    return writeGuest(
      path === "/api/watch" ? withStar(saved, f, body.watched)
        : path === "/api/mark" ? withMark(saved, f, body.state)
          : { ...saved, shows: { ...saved.shows, ...body } },
    );
  }
  try {
    await post(path, body);
  } catch (err) {
    if (err.status === 401) load(); // signed out since: carry on as a guest
    throw err;
  }
}

async function post(path, body) {
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const err = await r.json().catch(() => ({}));
    throw Object.assign(new Error(err.error || `HTTP ${r.status}`), { status: r.status });
  }
}

let timer = null;
function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(load, ms);
}

// A cinema added since this page opened has a blank logo until the stylesheet is read again.
function freshLogos(was, now) {
  const marks = (list) => JSON.stringify((list ?? []).map((c) => [c.id, c.logo, c.aspect, c.colours, c.pin]));
  if (marks(was) === marks(now)) return;
  const old = $('link[href^="/cinemas.css"]');
  const link = old.cloneNode();
  link.href = `/cinemas.css?${Date.now()}`;
  link.onload = () => old.remove(); // not before, or every logo would blink
  old.after(link);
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
    if (!first) freshLogos(state.listing.cinemas, body.cinemas);
    state.listing = body;
    state.data = personal(body);
    state.loadError = null;
    state.fetchedAt = Date.now();
    STATE_LABEL.track = several() ? "Not at your cinemas yet" : "Not at your cinema yet";
    first ? renderAll() : keepPlace(renderAll);
    if (body.discovery && (!state.horizon || Date.now() - state.horizon.at > (state.horizon.error || state.horizon.partial ? 1 : 12) * 3600_000)) explore("horizon");
    if (first) {
      for (const id of ["#timeline", "#starred"]) $(id).classList.add("fade-in"); // out of the skeleton
      // A reload or shared address with a film opens it over the page it names.
      const { film: key } = parseRoute(location.hash);
      if (key && film(key)) openDetails(key);
      else if (key && !body.discovery) writeRoute("replace", null);
    }
    schedule(REFRESH_MS);
  } catch (err) {
    state.loadError = err.message === "Failed to fetch" ? "Can't reach Showtime" : err.message;
    state.data ? renderStatus() : renderLoadError();
    schedule(ERROR_RETRY_MS);
  }
}

function film(key) {
  const away = state.imax?.films?.find((f) => f.key === key); // what the IMAX 70mm cinemas say of it
  // Starring one can bring it into the list, under ODEON's name for it.
  const local = state.data?.films.find((f) => f.key === key) ?? (away?.tmdbId && state.data?.films.find((f) => f.tmdbId === away.tmdbId));
  if (local) return local;
  const saved = state.data?.following.find((f) => f.key === key);
  const result = state.search?.films.find((f) => f.key === key) ?? datedFilms().find((f) => f.key === key);
  if (!saved && !result && !away) return unstarred.get(key) ?? null;
  return { ...away, ...result, ...saved, watched: Boolean(saved), imax: Boolean(state.data?.imax?.includes(key)) };
}

async function explore(type) {
  const search = type === "search";
  const query = state.q.trim();
  if (!state.data?.discovery || (search && !query)) return;
  const request = { films: (search ? null : state.horizon?.films) ?? [], returns: (search ? null : state.horizon?.returns) ?? [], loading: true, at: Date.now() };
  state[type] = request;
  if (search) renderTimeline();
  try {
    const response = await fetch(search ? `/api/search?q=${encodeURIComponent(query)}` : "/api/horizon");
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Couldn't load films");
    Object.assign(request, body);
  } catch (err) {
    request.error = err.message;
  }
  request.loading = false;
  if (state[type] !== request) return;
  if (!search && !isOwner() && !state.saving.size) state.data = personal(state.listing); // dates for a guest's stars
  // The dated films only show on Films, so nothing else needs drawing again for them.
  if (search || state.page === "films") keepPlace(renderTimeline);
  const { film: key } = parseRoute(location.hash);
  if (!search && key && !state.detailsKey && film(key)) openDetails(key); // an address naming one of them
}

// Films with a UK cinema date that none of your cinemas lists yet, soonest first.
function datedFilms() {
  const { films, following } = state.data ?? { films: [], following: [] };
  const today = todayIso();
  const known = new Set([...films, ...following].map((f) => f.tmdbId).filter(Boolean));
  const titles = new Map(films.map((f) => [f._n, f]));
  const unlabelled = new Map(films.map((f) => [norm(f.title.replace(/\([^)]*\)/g, " ")).trim(), f]));
  // "Film: The Subtitle" is the "Film" a cinema lists, and "Film" its "Film (50th Anniversary)",
  // when they open around the same day.
  const shortened = (f) => {
    const listed = unlabelled.get(norm(f.title).trim()) ?? (/[:–]/.test(f.title) && titles.get(norm(f.title.split(/[:–]/)[0])));
    return listed && Math.abs(Date.parse(dueDate(f)) - Date.parse(listed.releaseDate.slice(0, 10))) <= 14 * 864e5;
  };
  const found = [...(state.horizon?.returns ?? []), ...(state.horizon?.films ?? [])].filter((f) => {
    if ((f.tmdbId && known.has(f.tmdbId)) || titles.has(norm(f.title)) || shortened(f)) return false;
    if (f.tmdbId) known.add(f.tmdbId);
    return true;
  });
  return [...following, ...found].filter((f) => dueDate(f) >= today).sort((a, b) => dueDate(a).localeCompare(dueDate(b)));
}

// ---------- scroll and focus preservation ----------

// On a phone the modes scroll away under the header and only the filter row stays pinned.
const phone = matchMedia("(width <= 760px)");
// Measured from the bar itself: on a short screen it isn't pinned, and offsetTop then counts from the page.
const browseTuck = () => (phone.matches ? $("#subbar").getBoundingClientRect().top - $("#browse").getBoundingClientRect().top : 0);
const stickyTop = () => $("#searchbar").offsetHeight + (getComputedStyle($("#browse")).position === "sticky" ? $("#browse").offsetHeight - browseTuck() : 0);

// Re-rendering above the reader (the Starred list on a phone) must not move what they're looking at.
function keepPlace(fn, anchorEl = null) {
  let anchor = anchorEl && !anchorEl.closest("dialog") ? anchorEl : null;
  if (!anchor && $("#details").open && state.detailsKey) anchor = $(`#timeline [data-open="${CSS.escape(state.detailsKey)}"]`);
  // At the top of the page there is no place to keep: stay at the top.
  if (!anchor && window.scrollY > 0) {
    const top = stickyTop();
    anchor = $$(`${state.page === "imax" ? "#ix-films" : "#timeline"} [data-open]`).find((el) => el.getBoundingClientRect().bottom > top);
  }
  const zone = anchor?.closest("[data-zone]")?.dataset.zone;
  const key = anchor?.dataset.open ?? anchor?.dataset.star;
  const attr = anchor?.dataset.open ? "data-open" : "data-star";
  const before = anchor?.getBoundingClientRect().top;
  const focused = document.activeElement;
  const focusZone = focused?.closest?.("[data-zone]")?.dataset.zone ?? "timeline";
  const focusSel =
    focused?.dataset?.star || focused?.dataset?.open
      ? `[data-zone="${focusZone}"] [${focused.dataset.star ? "data-star" : "data-open"}="${CSS.escape(focused.dataset.star ?? focused.dataset.open)}"]:not([aria-hidden])`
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
  const { odeon, tmdb, own } = posterUrls(f, css, window.devicePixelRatio || 1);
  const [src, fallback] = odeon && tmdb && smallPosters.has(posterId(odeon)) ? [tmdb, odeon] : [odeon ?? tmdb ?? own, odeon && tmdb];
  return { src, backup: fallback ? ` data-fallback="${esc(fallback)}"` : "" };
}
const LARGE_ART = new Set(["rounded-field"]); // cards; everything else is a thumbnail

function poster(f, cls) {
  const { src, backup } = posterSources(f, LARGE_ART.has(cls) ? 200 : 100);
  if (!src) return posterless(cls, initial(f), f.title);
  return `<img class="poster shrink-0 object-cover ${cls}" src="${esc(src)}" alt="" loading="lazy" decoding="async" data-title="${esc(f.title)}" data-initial="${esc(initial(f))}"${backup}>`;
}

// A poster card names an anniversary, unless the title does; other re-releases get their year.
const namesAnniversary = (f) => Boolean(anniversaryOf(f)) && !/anniversary/i.test(f.title);
function reTag(f) {
  if (!f.reRelease) return "";
  const age = anniversaryOf(f);
  const label = age ? `${ordinal(age)} anniversary` : "Re-release";
  return `<span class="release-label${namesAnniversary(f) ? "" : " for-list"}">${label}${f.originalYear ? `, ${esc(f.originalYear)}` : ""}</span>`;
}

const STATE_LABEL = { now: "Showing now", sale: "Tickets on sale", await: "Awaiting tickets", track: "Not at your cinema yet" };
function bookingState(f) {
  if (f.status === "following") return "track";
  if (f.status !== "bookable") return "await";
  // Out, or a one-off elsewhere, and on within the week. A showing further off is on sale.
  return (f.elsewhere || f.releaseDate?.slice(0, 10) <= todayIso()) && daysUntil(f.firstDate) < 7 ? "now" : "sale";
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
  if (f.unidentified) return ""; // a distributor's listing TMDB couldn't place: nothing to follow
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
  $("#nav-cinemas").hidden = !several();
  $("#nav-imax").hidden = !d.imax;
  $("#cinema-btn").hidden = several(); // the Cinemas page says it better
  $("#cinema").textContent = several() ? plural(d.cinemas.length, "cinema") : d.cinema;
  $("#s-cinema").innerHTML = several()
    ? `<ul class="s-cinemas">${d.cinemas.map((c) => `<li><span class="s-cin">${cinemaMark(c)}</span><span class="hint">${
        c.id === "odeon" ? esc(d.cinema) : c.missing ? "Couldn’t be read. Retrying." : !c.checkedAt ? "Reading its times" : `${c.name === c.short ? "Read" : `${esc(c.name)}, read`} ${clock(c.checkedAt)}${c.stale ? ", now retrying" : ""}`}</span></li>`).join("")}</ul>`
    : esc(d.cinema);
  $("#s-cinema-hint").textContent = several()
    ? isOwner() ? "Alerts follow ODEON. The other cinemas are here to browse and book." : "Tickets are booked on each cinema’s own site."
    : isOwner() ? "Listings and alerts follow the cinema configured on your server." : "Listings follow the cinema configured on the server.";
  $("#sync").textContent = d.checkedAt ? `Checked ${clock(d.checkedAt)}` : "";
  $("#sync").title = d.nextCheckAt ? `Next check ${clock(d.nextCheckAt)}` : "";
  const problem = state.loadError
    ? `${state.loadError}. Showing listings from ${clock(d.checkedAt)}; retrying.`
    : d.lastError
      ? `Checks are failing${isOwner() ? ", so alerts are paused" : ""}. Listings are from ${clock(d.checkedAt)}.`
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

function renderCinemaFilter() {
  const chosen = chosenCinemas();
  const on = [...(chosen ?? [])];
  const label = !on.length ? "All cinemas" : on.length === 1 ? cinemaOf(on[0]).short : plural(on.length, "cinema");
  for (const button of $$("[data-cinemas]")) {
    button.hidden = !several();
    button.classList.toggle("on", Boolean(on.length));
    $(".l", button).textContent = label;
    button.setAttribute("aria-label", `Cinemas: ${on.length ? on.map((id) => cinemaOf(id).name).join(", ") : "all"}`);
  }
  if (!several()) return;
  const rows = [`<label><input type="checkbox" data-cinema="" ${on.length ? "" : "checked"}><span class="cin-name">All cinemas</span></label>`,
    ...state.data.cinemas.map((c) => `<label><input type="checkbox" data-cinema="${esc(c.id)}" ${chosen?.has(c.id) ? "checked" : ""}>${cinemaMark(c)}</label>`)].join("");
  for (const pop of $$(".cin-pop")) {
    if (pop.dataset.sig === rows) continue;
    const focus = pop.contains(document.activeElement) ? document.activeElement.dataset.cinema : null;
    pop.dataset.sig = rows;
    pop.innerHTML = rows;
    if (focus !== null) $(`[data-cinema="${CSS.escape(focus)}"]`, pop)?.focus({ preventScroll: true });
  }
}

// TMDB's score ranks the lists. Until it has been read there's nothing to rank by.
const canRank = () => state.data.films.some((f) => f.popularity != null);
const ranked = () => state.popular && !state.q.trim() && canRank();
const popularFirst = (a, b) => (b.popularity ?? -1) - (a.popularity ?? -1);

function renderFilter() {
  renderCinemaFilter();
  $("#popular").classList.toggle("hidden", !canRank());
  $("#popular").setAttribute("aria-pressed", String(state.popular));
}

// ---------- favourites ----------

// Strip and page order: on sale, showing, awaiting (soonest first), not here yet.
const FAV_ORDER = { sale: 0, now: 1, await: 2, track: 3 };
const FAV_GROUPS = [
  ["sale", ""],
  ["now", ""],
  ["await", "Countdown to the release date"],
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

function seatState(s) {
  if (s.soldOut || !s.bookUrl) return { text: "Sold out", off: true };
  const seat = s.seat;
  if (!seat) return { text: "" };
  if (seat.available < 20 || seat.pct >= 88) return { text: seat.available == null ? "Nearly full" : `${plural(seat.available, "seat")} left`, few: true };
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
      const cinema = several() ? cinemaOf(s.venue) : null;
      const label = [`Book ${time}`, cinema?.name, s.format, day, a.text].filter(Boolean).join(", ");
      const body = `<b>${time}</b><small>${esc(cinema?.short ?? s.format)}${a.few && !cinema && s.seat.available != null ? `\u2002<em>${esc(String(s.seat.available))}</em>` : ""}</small>${meter(s.soldOut ? 100 : s.seat?.pct, seatsPending(s))}`;
      return a.off
        ? `<li data-sid="${esc(s.id)}"><span class="nx-time out" role="img" aria-label="${esc(label)}">${body}</span></li>`
        : `<li data-sid="${esc(s.id)}"><a class="nx-time${a.few ? " few" : ""}" href="${esc(s.bookUrl)}" target="_blank" rel="noopener" aria-label="${esc(label)}">${body}</a></li>`;
    }).join("")}
    ${moreTimes(f, next.more)}${shown.length > 2 ? moreTimes(f, next.more + 1, " nx-narrow") : ""}
  </ul>`;
}

// A narrow card shows two times instead of three, so its count of the rest is one higher.
const moreTimes = (f, n, cls = "") =>
  n ? `<li class="nx-rest${cls}"><button type="button" class="nx-more" data-open="${esc(f.key)}" aria-label="All times for ${esc(f.title)}">+${n}</button></li>` : "";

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

// Phones keep one row to swipe; wider screens get a grid of up to two rows.
let railShape = "";
function railGrid(count) {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  if (phone.matches) return { columns: 1, shown: count };
  return favouriteGrid(count, ($("#rail").clientWidth || $("#main .wrap").clientWidth) / rem);
}
new ResizeObserver(() => {
  if (!$("#rail").clientWidth) return;
  const { columns, shown } = railGrid(favourites().filter((f) => !isPast(f)).length);
  if (`${columns}/${shown}` !== railShape) renderRail();
}).observe($("#rail"));

function renderRail() {
  const favs = favourites().filter((f) => !isPast(f)); // finished runs live on the Favourites page only
  const newCount = favs.filter((f) => isNewSale(f)).length;
  $("#rail").hidden = !favs.length;
  $("#starred-count").textContent = favs.length ? plural(favs.length, "film") : "";
  const news = $("#starred-news");
  news.textContent = newCount ? `${newCount} just on sale` : "";
  news.hidden = !newCount;
  // Films with times to book lead. Only the cards on show are drawn, so only their times are fetched.
  const ordered = [...favs].sort((a, b) => (b.status === "bookable") - (a.status === "bookable"));
  const { columns, shown } = railGrid(favs.length);
  const list = $("#starred");
  list.style.setProperty("--columns", columns);
  list.innerHTML = ordered.slice(0, shown).map(railItem).join("");
  railShape = `${columns}/${shown}`;
  $("#starred-all").textContent = shown < favs.length ? `See all ${favs.length}` : "See all";
  settleBars(list);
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
  <div class="fv-sechead"><h2 id="fv-tl-h" class="fv-h2">Next ten weeks</h2><span class="fv-meta">Release dates and first showings</span></div>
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
  <p class="fv-lede">${isOwner() ? "Star a film and Showtime will watch ODEON for you, alerting you the moment tickets go on sale." : "Star a film to keep it here. Your stars are saved in this browser."}</p>
  <div class="fv-actions fv-center">
    <button type="button" class="btn btn-p" data-page="films">Browse upcoming films</button>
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

// Upcoming is a rolling list plus complete calendar months.
function releaseGroups(films) {
  const months = new Map();
  for (const film of films) {
    const ym = dueDate(film).slice(0, 7);
    if (!months.has(ym)) months.set(ym, []);
    months.get(ym).push(film);
  }
  return months;
}

// Re-releases: the ones you can book, then the ones still to get tickets.
function oldFilmGroups(films) {
  const groups = Object.entries({ sale: films.filter((f) => f.status === "bookable"), later: films.filter((f) => f.status !== "bookable") });
  return new Map(groups.filter(([, list]) => list.length));
}
const oldFilmTitle = (id, list) => (id === "sale" ? "On sale near you" : list.every(anniversaryOf) ? "Anniversaries to come" : "Still to come");

// "December" this year, "January 2027" otherwise: the same words on the tab and the heading.
function monthTitle(ym) {
  return fmt(`${ym}-01`, { month: "long", ...(ym.slice(0, 4) !== todayIso().slice(0, 4) && { year: "numeric" }) });
}

const MODES = { now: "Showing now", upcoming: "Upcoming", rereleases: "Re-releases" };

// The primary modes, then the months of Upcoming as a quieter strip. A month tab holds
// exactly the films its Upcoming heading counts.
function renderPeriods(periods) {
  const previous = document.activeElement?.dataset.period;
  const mode = MODES[state.period] ? state.period : "upcoming";
  const modes = Object.entries(MODES).filter(([key]) => periods.has(key)).map(([key, name]) => {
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
  const browsing = !state.q.trim();
  $("#periods").hidden = !browsing;
  if (!browsing) $("#months-row").hidden = true;
  // A search looks at every cinema; browsing keeps to the chosen ones.
  const chosen = chosenCinemas();
  const dated = words.length || chosen ? [] : datedFilms();
  const shown = [...(words.length ? films : films.map((f) => atCinemas(f, chosen)).filter(Boolean)), ...dated]
    .filter((f) => words.length || !isHidden(f));
  if (!browsing) return words.length ? shown.filter((f) => words.every((word) => f._n.includes(word))) : [];

  const monthStart = today.slice(0, 7) + "-01";
  const byDate = (a, b) => dueDate(a).localeCompare(dueDate(b)) || a.title.localeCompare(b.title);

  const periods = new Map();
  const { now, upcoming, rereleases } = sortFilms(shown, isShowing, monthStart);
  if (now.length) periods.set("now", now.sort(leavingFirst));
  if (upcoming.length) periods.set("upcoming", upcoming.sort(byDate));
  if (rereleases.length) periods.set("rereleases", rereleases.sort(byDate));
  for (const [ym, list] of releaseGroups(upcoming)) periods.set(ym, list);
  if (!periods.size) {
    $("#periods").hidden = true;
    return [];
  }
  if (!periods.has(state.period)) state.period = periods.has("upcoming") ? "upcoming" : periods.keys().next().value;
  renderPeriods(periods);
  const list = periods.get(state.period);
  return ranked() ? [...list].sort(popularFirst) : list; // ones without a score keep their order, last
}

// Rotten Tomatoes' own three states: under 60% is rotten, and the best-reviewed are certified.
const criticsMark = (v, certified) => (v < 60 ? ["s-rotten", "rotten"] : certified ? ["s-certified", "certified fresh"] : ["s-fresh", "fresh"]);

// Under a film's title: the critics' score and Letterboxd's, whichever there are.
function scoreLine({ scores }) {
  if (!scores) return "";
  const item = (mark, value, unit, say) =>
    `<span class="film-score"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#${mark}"/></svg><span aria-hidden="true">${value}${unit}</span><span class="sr-only">${say}</span></span>`;
  const { tomatoes, certified, letterboxd } = scores;
  const [mark, word] = tomatoes == null ? [] : criticsMark(tomatoes, certified);
  return `<span class="film-scores">${tomatoes == null ? "" : item(mark, Math.round(tomatoes), "%", `Rotten Tomatoes critics ${Math.round(tomatoes)}%, ${word}. `)}${
    letterboxd == null ? "" : item("s-lb", letterboxd.toFixed(1), "/5", `Letterboxd ${letterboxd.toFixed(1)} out of 5. `)}</span>`;
}

// A poster card's one line under the scores: when you can see it, and whether you can book.
function cardLine(f, { showing, last, date }) {
  if (last) return last;
  const state = bookingState(f);
  const text = showing ? f.firstDate === f.lastDate ? `${nextDay(f.firstDate)} only` : `Until ${shortDay(f.lastDate)}`
    : state === "sale" ? `${date}, on sale` : date;
  return `<span class="st st-${state}"><i aria-hidden="true"></i><span>${state === "sale" ? "" : `<span class="sr-only">${STATE_LABEL[state]}. </span>`}${esc(text)}</span></span>`;
}

// Both views come from the same markup: a poster card shows the title, scores and one line,
// and the list, which has the width, says the rest. "for-grid" and "for-list" pick between them.
function filmRow(f) {
  const day = dueDate(f);
  const showing = isShowing(f);
  // A film that's showing says when you can next see it; its release date no longer matters.
  const external = f.status === "following";
  const date = showing ? nextDay(f.firstDate) : day ? `${external ? "UK " : ""}${day === todayIso() ? "Today" : shortDay(day)}` : f.originalYear ?? "Date unknown";
  const last = lastTag(f);
  const action = { now: "See times", sale: "Book tickets", await: "See details", track: "See details" }[bookingState(f)];
  const label = external && !day && !f.watched ? "" : bookingLabel(f, showing && !last && f.lastDate ? f.firstDate === f.lastDate ? "One day only" : `Showing until ${shortDay(f.lastDate)}` : undefined);
  const where = whereLine(f);
  const badge = isNewSale(f) ? tagNew() : hasFresh(f) ? tagNew("New dates") : "";
  const corner = tagMark(f) || badge;
  return `<li class="film-entry">
  <button type="button" class="film-row listing-row" data-open="${esc(f.key)}">
    <span class="cover">${poster(f, "rounded-field")}${corner ? `<span class="film-corner for-grid">${corner}</span>` : ""}<span class="action-hint" aria-hidden="true">${action}</span></span>
    <span class="film-copy">
      ${reTag(f)}
      <span class="clamp-2 film-title">${titleHtml(f)}${f.reRelease && f.originalYear && !namesAnniversary(f) ? ` <span class="film-year for-grid">${esc(f.originalYear)}</span>` : ""}</span>
      ${scoreLine(f)}
      <span class="film-line for-grid">${cardLine(f, { showing, last, date: String(date) })}</span>
      <span class="film-meta">${meta(f, 20, [esc(date), f.event && "Event"])}</span>
      ${label || badge || last || markOf(f) ? `<span class="film-state">${label}${tagMark(f)}${last}${badge}</span>` : ""}
      ${where ? `<span class="film-where"><span class="sr-only">At </span>${esc(where)}</span>` : ""}
    </span>
  </button>
  ${starButton(f)}
</li>`;
}

function discoveryDate(f) {
  if (f.distribution) return shortDay(f.distribution.date);
  if (f.ukDate) return shortDay(f.ukDate);
  return f.originalYear ?? "Date unknown";
}

function discoverySection(id, title, note, films) {
  if (!films.length) return "";
  return `<section class="hz-sec" aria-labelledby="${id}">
    <div class="hz-head">
      <h2 tabindex="-1" id="${id}" class="hz-h2">${title}</h2>
      <span class="hz-meta">${plural(films.length, "film")}</span>
    </div>
    ${note ? `<p class="hz-note">${note}</p>` : ""}
    <ol class="catalogue">${films.map(filmRow).join("")}</ol>
  </section>`;
}

const scheduleLink = '<a class="link" href="https://filmdistributorsassociation.com/release-schedule/all-future-releases/" target="_blank" rel="noopener">Film Distributors’ Association</a>';

// ---------- search beyond your cinemas ----------

function hzPrompt(type, request, search) {
  const action = search && !request ? `Search TMDB for “${esc(state.q.trim())}”` : "Try again";
  return `<div class="hz-prompt">
    <p>${request ? esc(request.error) : `Find a film before ODEON lists it${isOwner() ? " and star it for alerts" : ""}.`}</p>
    <button type="button" data-explore="${type}" class="btn">${icon("search")}${action}</button>
  </div>`;
}

const hzChecking = '<p class="hz-status" role="status"><span class="loading loading-spinner loading-sm"></span>Checking TMDB…</p>';

function hzSearch(request, saved, more, discovery, local) {
  const note = !isOwner() ? "" : discovery ? "Showtime checks these for UK cinema dates and local tickets." : "Star checks need a TMDB key. Your starred films are still here.";
  const html = discoverySection("following", `Starred, ${STATE_LABEL.track.toLowerCase()}`, note, saved);
  if (!discovery) return html;
  if (!request && autoSearches(local)) return html + hzChecking;
  if (!request || request.error) return html + hzPrompt("search", request, true);
  if (request.loading) return html + hzChecking;
  const partial = request.partial ? '<p role="status" class="hz-note">Some TMDB results are temporarily unavailable. <button type="button" class="hz-link" data-explore="search">Try again</button></p>' : "";
  if (!more.length) return html + partial + `<p class="hz-empty" role="status">No ${local ? "other " : ""}matches on TMDB.</p>`;
  return html + partial + discoverySection("elsewhere", local ? "More on TMDB" : "Matches on TMDB",
    `${isOwner() ? "Star a film to follow it before ODEON lists it. " : ""}Years refer to the original release.`, more);
}

const hzRelease = (f) => f.distribution?.date ?? f.ukDate;

// Nothing here matches the title, so TMDB is asked without a press once typing pauses.
const SEARCH_PAUSE_MS = 600;
let searchTimer = null;
const autoSearches = (local) => !local && !state.search && Boolean(state.data.discovery) && state.q.trim().length > 1;
function queueSearch(local) {
  clearTimeout(searchTimer);
  if (!autoSearches(local)) return;
  const q = state.q;
  searchTimer = setTimeout(() => {
    if (state.page === "films" && state.q === q && autoSearches(local)) explore("search");
  }, SEARCH_PAUSE_MS);
}

function discoveryResults(local = 0) {
  const request = state.search;
  const { following, films, discovery } = state.data;
  const query = norm(state.q);
  const saved = following
    .filter((f) => (query ? norm(f.title).includes(query) : f.title.includes(state.q.trim())))
    .map((f) => {
      const candidate = request?.films.find((item) => item.tmdbId === f.tmdbId);
      return candidate ? { ...candidate, ...f, ukDate: f.ukDate ?? candidate.ukDate, distribution: f.distribution ?? candidate.distribution } : f;
    });
  const known = new Set([...films, ...following].map((f) => f.tmdbId));
  const more = (request?.films ?? []).filter((f) => !known.has(f.tmdbId));
  return `<div class="hz">${hzSearch(request, saved, more, discovery, local)}</div>`;
}

function renderTimeline() {
  const el = $("#timeline");
  el.removeAttribute("aria-busy");
  if ((state.page === "cinemas" && !several()) || (state.page === "imax" && !state.data.imax)) { // nothing to put there
    state.page = "films";
    writeRoute("replace");
  }
  const home = state.page === "films";
  const search = Boolean(state.q.trim());
  document.body.dataset.page = state.page;
  document.body.classList.toggle("searching", search);
  $("#browse").hidden = !home;
  $("#settings").hidden = state.page !== "settings";
  $("#cinemas-page").hidden = state.page !== "cinemas";
  $("#imax-page").hidden = state.page !== "imax";
  $("#listings").hidden = ["settings", "cinemas", "imax"].includes(state.page);
  $("#films-h").hidden = !home;
  for (const b of $$(".site-nav button, #open-settings")) {
    if (b.dataset.page === state.page) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  document.title = ({ films: "Films", cinemas: "Cinemas", imax: "IMAX 70mm", favourites: "Favourites", settings: "Settings" })[state.page] + " – Showtime";
  if (state.page === "settings") return;
  if (state.page === "cinemas") return renderCinemas();
  if (state.page === "imax") return renderImaxPage();
  if (state.page === "favourites") {
    $("#result-count").hidden = true;
    return renderFavourites();
  }
  const films = listed();
  queueSearch(search ? films.length : 1);
  const result = $("#result-count");
  // A search says its count in the heading; this only announces it.
  result.hidden = !search;
  result.textContent = search ? `${plural(films.length, "film")} at ${several() ? "your cinemas" : state.data.cinema}` : "";
  const extra = search ? discoveryResults(films.length) : "";
  if (!films.length && search) {
    el.innerHTML = `<p class="search-none">Nothing at ${esc(atYours())} matches “${esc(state.q.trim())}” yet.</p>` + extra;
    return;
  }
  if (!films.length) {
    const msg = chosenCinemas()
      ? "Nothing at the cinemas you’ve chosen."
      : "Nothing announced yet. ODEON adds films a few weeks to months ahead.";
    el.innerHTML = `<div class="empty-list"><p>${msg}</p>${chosenCinemas() ? '<button class="btn" data-all-cinemas>Show all cinemas</button>' : ""}</div>` + extra;
    return;
  }
  const now = !search && state.period === "now";
  const old = !search && state.period === "rereleases";
  const popular = ranked(); // one list in order, not split by month or by where it's showing
  const groups = now || search || popular ? new Map([["results", films]]) : old ? oldFilmGroups(films) : releaseGroups(films);
  const listings = [...groups].map(([ym, list]) => {
    const title = search ? `Results for “${esc(state.q.trim())}”` : now ? "Showing now"
      : old && !popular ? oldFilmTitle(ym, list) : !popular ? monthTitle(ym) : old ? "Popular re-releases" : state.period === "upcoming" ? "Popular upcoming films" : `Popular in ${monthTitle(state.period)}`;
    const sale = list.filter((f) => bookingState(f) === "sale").length;
    // Films at your cinemas come first; the ones with only a UK date follow under their own line.
    const soon = search || popular || old ? [] : list.filter((f) => bookingState(f) === "track");
    const here = list.filter((f) => !soon.includes(f));
    return `<section class="month-group" aria-labelledby="m-${esc(ym)}">
      <div class="month-head${now ? " sr-only" : ""}"><h2 id="m-${esc(ym)}">${title}</h2>
        <span>${plural(list.length, "film")}${sale && ym !== "sale" ? `, ${sale} on sale` : ""}</span>
      </div>
      ${here.length ? `<ol class="catalogue">${here.map(filmRow).join("")}</ol>` : ""}
      ${soon.length ? `<h3 class="soon-h">${STATE_LABEL.track}<span>${plural(soon.length, "film")} with a UK date</span></h3><ol class="catalogue">${soon.map(filmRow).join("")}</ol>` : ""}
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

// ---------- cinemas page ----------
// The map is a picture of the list under it: everything a pin does, the list does too.

const PROGRAMME_TTL_MS = 5 * 60_000;
let cinemaMap = null; // set once map.json has loaded
let mapAsked = false;

const badge = (c) => (c.logo ? `<span class="cin-logo cin-${esc(c.id)}" aria-hidden="true"></span>` : esc(c.short[0]));
const shownFilms = (keys) => keys.filter((key) => { const f = film(key); return f && (!isHidden(f) || f.watched); });

async function loadMap() {
  if (mapAsked || !state.data.map) return;
  mapAsked = true;
  const places = state.data.cinemas.filter((c) => c.at);
  if (!places.length) return;
  try {
    const [{ createMap }, map] = await Promise.all([import("/map.js"), fetch("/map.json").then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })]);
    const box = $("#c-map");
    // The list does the same for a keyboard, so the pins stay out of the tab order.
    $(".pins", box).innerHTML = places.map((c) => `<button type="button" class="badge cin-${esc(c.id)}" data-cinema-page="${esc(c.id)}" tabindex="-1" title="${esc(c.name)}" aria-label="${esc(c.name)}">${badge(c)}</button>`).join("");
    box.hidden = false;
    cinemaMap = createMap(box, map, places.map((c) => ({ id: c.id, at: c.at, el: $(`[data-cinema-page="${CSS.escape(c.id)}"]`, box) })));
    cinemaMap.select(state.cinema);
  } catch {
    mapAsked = false; // the list works without it; try again next time the page opens
  }
}

const programmeKey = () => `${state.cinema}|${state.cinemaDay ?? ""}`;
async function loadProgramme() {
  const key = programmeKey();
  const hit = state.programmes.get(key);
  if (hit && (hit.loading || Date.now() - hit.at < (hit.error || hit.data?.failed ? 30_000 : PROGRAMME_TTL_MS))) return;
  const [cinema, date] = key.split("|");
  state.programmes.set(key, { ...hit, loading: true });
  const done = { at: 0 };
  try {
    const r = await fetch(`/api/programme?${new URLSearchParams({ cinema, ...(date && { date }) })}`, { cache: "no-store" });
    const body = await r.json();
    if (!r.ok) throw new Error(body.error || "Couldn’t load times");
    done.data = body;
  } catch (err) {
    Object.assign(done, { data: hit?.data, error: err.message });
  }
  done.at = Date.now();
  state.programmes.set(key, done);
  if (done.data?.date && !date) state.programmes.set(`${cinema}|${done.data.date}`, done);
  if (state.page === "cinemas" && programmeKey() === key) renderProgramme(true);
}

function pickCinema(id) {
  const changed = state.cinema !== id;
  state.cinema = id;
  if (changed) state.cinemaDay = null;
  try { localStorage.setItem("showtime.cinema", id); } catch {}
  writeRoute("replace", null);
  renderCinemas();
  // On a phone the times are below the fold: bring their heading up.
  const top = $("#c-programme").getBoundingClientRect().top;
  if (phone.matches && top > innerHeight * .6) window.scrollBy({ top: top - stickyTop() });
}

function cinemaTimes(showtimes, day) {
  return `<ul class="cp-times">${showtimes.map((s) => {
    const time = londonTime(s.startsAt);
    const off = s.soldOut || !s.bookUrl;
    const note = [s.format !== "Standard" && s.format, ...s.kinds].filter(Boolean).join(", ");
    const body = `<b>${time}</b>${off ? "<small>Sold out</small>" : note ? `<small>${esc(note)}</small>` : ""}`;
    const label = esc([off ? time : `Book ${time}`, note, day, off && "sold out"].filter(Boolean).join(", "));
    return `<li>${off ? `<span class="nx-time out" role="img" aria-label="${label}">${body}</span>`
      : `<a class="nx-time" href="${esc(s.bookUrl)}" target="_blank" rel="noopener" aria-label="${label}">${body}</a>`}</li>`;
  }).join("")}</ul>`;
}

function renderCinemas() {
  const { cinemas } = state.data;
  if (!cinemaOf(state.cinema)) {
    let last = null;
    try { last = localStorage.getItem("showtime.cinema"); } catch {}
    state.cinema = cinemaOf(last)?.id ?? cinemas[0].id;
    state.cinemaDay = null;
  }
  const list = cinemas.map((c) => {
    const films = state.data.films.filter((f) => f.at?.[c.id] && (!isHidden(f) || f.watched)).length;
    const say = c.missing ? "Couldn’t be read" : c.id !== "odeon" && !c.checkedAt ? "Reading its films" : plural(films, "film");
    return `<li><button type="button" class="cp-pick" data-cinema-page="${esc(c.id)}" aria-pressed="${c.id === state.cinema}"><span class="badge cin-${esc(c.id)}">${badge(c)}</span><span><b>${esc(c.short)}</b><small>${say}</small></span></button></li>`;
  }).join("");
  if ($("#c-list").dataset.html !== list) {
    const focus = document.activeElement?.closest("#c-list [data-cinema-page]")?.dataset.cinemaPage;
    $("#c-list").innerHTML = $("#c-list").dataset.html = list;
    if (focus) $(`#c-list [data-cinema-page="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }
  loadMap();
  cinemaMap?.select(state.cinema);
  renderProgramme();
  loadProgramme();
}

function renderProgramme(arrived = false) {
  const el = $("#c-programme");
  const c = cinemaOf(state.cinema);
  const hit = state.programmes.get(programmeKey());
  // While another day loads, its tab is chosen at once and the last day's films stay, dimmed.
  const known = hit?.data ?? [...state.programmes].reverse().find(([key, p]) => key.startsWith(`${c.id}|`) && p.data)?.[1].data;
  const waiting = !hit?.data && !hit?.error;
  const days = (known?.days ?? []).map((d) => ({ date: d.date, n: shownFilms(d.films).length })).filter((d) => d.n);
  const date = state.cinemaDay ?? known?.date ?? null;
  const films = (hit?.data ?? known)?.films.map((p) => ({ ...p, f: film(p.key) })).filter(({ f }) => f && (!isHidden(f) || f.watched))
    .sort((a, b) => (a.showtimes?.[0].startsAt ?? "").localeCompare(b.showtimes?.[0].startsAt ?? "") || a.f.title.localeCompare(b.f.title)) ?? [];
  const day = date ? relDay(date) : "";
  const directions = c.at && `https://www.google.com/maps/dir/?${new URLSearchParams({ api: "1", destination: c.at.join(",") })}`;
  const site = c.url ?? "https://www.odeon.co.uk/";
  const failed = hit?.error || hit?.data?.failed;
  const html = `<div class="cp-title"><h2>${esc(c.full ?? c.name)}</h2>
      <span class="cp-links">${directions ? `<a href="${esc(directions)}" target="_blank" rel="noopener">Directions${icon("arrow")}</a>` : ""}<a href="${esc(site)}" target="_blank" rel="noopener">Website${icon("arrow")}</a></span></div>
    ${days.length ? `<div class="fd-days" role="tablist" aria-label="Date" data-scroller>${days.map((d) => `<button type="button" role="tab" id="c-day-${d.date}" class="fd-day" data-cinema-day="${d.date}" aria-selected="${d.date === date}" aria-controls="c-films" tabindex="${d.date === date ? 0 : -1}"><span class="l">${esc(relDay(d.date))}</span><span class="n">${plural(d.n, "film")}</span></button>`).join("")}</div>` : ""}
    ${c.stale && c.checkedAt ? `<p class="cp-note">Times from ${clock(c.checkedAt)}. Showtime is trying again.</p>` : ""}
    ${failed && !waiting ? `<p class="cp-note" role="status">${esc(c.short)}’s times${day ? ` for ${esc(day.toLowerCase() === "today" || day === "Tomorrow" ? day.toLowerCase() : day)}` : ""} couldn’t be loaded just now. <button type="button" class="link" data-action="retry-programme">Try again</button></p>` : ""}
    <div id="c-films"${date ? ` role="tabpanel" aria-labelledby="c-day-${date}"` : ""}>${
      films.length ? `<ul class="cp-films${waiting ? " waiting" : ""}">${films.map(({ f, showtimes }) => `<li class="cp-film">
        <button type="button" data-open="${esc(f.key)}" data-day="${esc(date)}" tabindex="-1" aria-hidden="true">${poster(f, "rl-thumb")}</button>
        <div class="cp-tx"><button type="button" class="cp-name" data-open="${esc(f.key)}" data-day="${esc(date)}">${titleHtml(f)}</button>${scoreLine(f)}<span class="film-meta">${meta(f, 20)}</span></div>
        ${showtimes ? cinemaTimes(showtimes, day) : `<p class="cp-note">Times not available</p>`}
        ${favStar(f)}
      </li>`).join("")}</ul>`
      : waiting ? '<div class="cp-sk"></div><div class="cp-sk"></div><div class="cp-sk"></div>'
      : failed ? "" : `<p class="cp-note">${c.missing ? `${esc(c.name)} couldn’t be read. Its website has the times.` : date ? "No more showings this day." : "Nothing listed yet."}</p>`}</div>`;
  if (el.dataset.html === html) return;
  const strip = $(".fd-days", el);
  const scroll = el.dataset.cinema === c.id ? strip?.scrollLeft ?? 0 : 0;
  const active = el.contains(document.activeElement) ? document.activeElement : null;
  const focus = active && ["cinemaDay", "star", "open"].filter((k) => active.dataset[k]).map((k) => `[data-${k === "cinemaDay" ? "cinema-day" : k}="${CSS.escape(active.dataset[k])}"]:not([aria-hidden])`)[0];
  el.innerHTML = el.dataset.html = html;
  el.dataset.cinema = c.id;
  const tabs = $(".fd-days", el);
  if (tabs) {
    tabs.scrollLeft = scroll;
    const on = $('[aria-selected="true"]', tabs);
    if (on && (on.offsetLeft < tabs.scrollLeft || on.offsetLeft + on.offsetWidth > tabs.scrollLeft + tabs.clientWidth)) tabs.scrollLeft = on.offsetLeft - (tabs.clientWidth - on.offsetWidth) / 2;
  }
  if (focus) $(focus, el)?.focus({ preventScroll: true });
  if (arrived) $("#c-said").textContent = [c.name, day, failed ? "times couldn’t be loaded" : plural(films.length, "film")].filter(Boolean).join(", ");
  updateFades();
}

// Arrow keys move along the days; Enter or Space opens one, so passing over a day never loads it.
$("#c-programme").addEventListener("keydown", (e) => {
  const tab = e.target.closest('[role="tab"]');
  if (!tab) return;
  const tabs = $$('[role="tab"]', tab.parentElement);
  const i = tabs.indexOf(tab);
  const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  tabs[(to + tabs.length) % tabs.length].focus();
});

function detailsStatus(f) {
  // The booking state as colour + shape + words: { tone: now|sale|await|track, label, sub }.
  // The sub line is the one place the film page states its key date.
  const today = todayIso();
  if (f.status === "bookable") {
    const where = cinemasOf(f);
    const place = !where.length ? "" : where.length === 1 ? ` at ${esc(where[0].short)}` : ` at ${where.length} cinemas`;
    const range =
      f.firstDate && f.lastDate && f.firstDate !== f.lastDate
        ? `Screenings ${dayMonth(f.firstDate)} – ${dayMonth(f.lastDate)}`
        : f.firstDate
          ? `Screening ${longDay(f.firstDate)}`
          : "";
    return bookingState(f) === "sale"
      ? { tone: "sale", label: STATE_LABEL.sale + place, sub: range }
      : { tone: "now", label: STATE_LABEL.now + place, sub: range };
  }
  if (f.status === "following") {
    const cached = f.distribution && state.data.scheduleStatus === "stale" ? " (cached)" : "";
    if (f.distribution || f.ukDate) return { tone: "track", label: STATE_LABEL.track, sub: `UK cinema date ${discoveryDate(f)}${cached}` };
    return { tone: "track", label: STATE_LABEL.track, sub: f.imax ? "Only in IMAX 70mm for now" : f.watched && isOwner() ? "Starred for future ODEON screenings" : "No current listing" };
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
const artSrc = (f) => f.poster || (f.tmdbPoster && `https://image.tmdb.org/t/p/w342${f.tmdbPoster}`) || f.art || "";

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
  const bookable = f.status === "bookable";
  const following = f.status === "following";
  const st = detailsStatus(f);
  const bg = artSrc(f);
  const scene = f.backdrop ? backdropUrls(f.backdrop) : null;
  const year = f.reRelease && f.originalYear ? ` <span class="fd-year">${esc(f.originalYear)}</span>` : "";
  const metaLine = meta(f, 22, [f.event && "Event"]);
  const kicker = several() || following ? "" : `<p class="fd-where">${esc(data.cinema)}</p>`;
  const reKick = f.reRelease ? `<p class="fd-kick">${anniversaryOf(f) ? ordinal(anniversaryOf(f)) + " anniversary" : "Re-release"}</p>` : "";
  const synOpen = $("#d-syn")?.dataset.open === "true" && $("#d-syn")?.dataset.key === f.key;

  // Starring is the owner's one alert control; it's the main next step until a film is bookable.
  const star = f.unidentified ? "" : `<button type="button" class="btn${!f.watched && !bookable ? " btn-p" : ""}" data-star="${esc(f.key)}" aria-pressed="${Boolean(f.watched)}">${icon("star")}${
    f.watched ? "Starred" : bookable || !isOwner() ? "Star" : "Star and alert me"
  }</button>`;
  const trailer = f.trailer
    ? `<a class="btn fd-only-m" href="${esc(f.trailer)}" target="_blank" rel="noopener">${icon("play")}Trailer</a>`
    : "";
  const page = !bookable && f.url
    ? `<a class="btn btn-g" href="${esc(f.url)}" target="_blank" rel="noopener">${following ? "TMDB" : "ODEON"} page${icon("arrow")}</a>`
    : "";

  // Facts the header doesn't already state.
  const facts = [];
  if (f.reRelease && f.originalYear) facts.push(["Original release", esc(f.originalYear)]);
  if (f.distribution) facts.push(["Distributor", esc(f.distribution.distributor)]);
  if (!f.runtime) facts.push(["Running time", "To be confirmed"]);
  if (f.distribution) facts.push(["Source", scheduleLink]);

  const atOdeon = several() ? " at ODEON" : "";
  const guestLine = f.watched ? `${icon("star", "fd-star-on")}Starred. It’s in your favourites in this browser.` : "Star it to keep it in your favourites.";
  const alertLine = !isOwner() ? guestLine : f.watched
    ? `${icon("star", "fd-star-on")}Starred. Discord will ping you when tickets go on sale${atOdeon}.`
    : `Star it and Discord will ping you the moment tickets go on sale${atOdeon}.`;
  // Bookable, but not at the cinema alerts follow.
  const odeonLine = isOwner() && bookable && several() && !f.at?.odeon
    ? f.elsewhere || f.releaseDate.slice(0, 10) < todayIso()
      ? `<p class="fd-alert-line">${f.watched ? `${icon("star", "fd-star-on")}Starred. Discord will ping you if it comes to ODEON.` : "Not at ODEON. Star it and Discord will ping you if it arrives."}</p>`
      : `<p class="fd-alert-line">${f.watched ? `${icon("star", "fd-star-on")}<span>ODEON hasn’t put tickets on sale yet. Discord will ping you when it does.</span>` : "ODEON hasn’t put tickets on sale yet. Star it and Discord will ping you when it does."}</p>`
    : "";
  let section = "";
  if (bookable) {
    section = `<section class="fd-section fd-showtimes" aria-labelledby="d-times-h">
      <div class="fd-times-head"><h2 id="d-times-h" class="fd-h2">Showtimes</h2>${cinemasOf(f).length > 1 ? cinemaButton("cin-pop-film") : ""}</div>
      <div id="d-times"></div>
      ${odeonLine}
      <div id="booking" class="fd-bookbar"></div>
    </section>`;
  } else if (!following) {
    section = `<section class="fd-section" aria-labelledby="d-wait-h"><div class="fd-panel">
      <h2 id="d-wait-h" class="fd-h2">${st.label === STATE_LABEL.await ? "Tickets aren’t on sale yet" : "No screenings here yet"}</h2>
      <p class="fd-panel-p">${several() ? "None of your cinemas has listed" : `ODEON hasn’t listed`} any showtimes for it${several() ? "" : ` at ${esc(data.cinema)}`} yet.</p>
      <p class="fd-alert-line">${alertLine}</p>
      ${f.releaseDate.slice(0, 10) >= todayIso() ? calendarButton() : ""}
      ${data.checkedAt ? `<p class="fd-label">Last checked ${clock(data.checkedAt)}${data.nextCheckAt ? `, next ${clock(data.nextCheckAt)}` : ""}</p>` : ""}
    </div></section>`;
  } else {
    const title = f.distribution || f.ukDate ? "Coming to UK cinemas" : "Not listed yet";
    const why = f.distribution
      ? `${esc(f.distribution.distributor)} has dated it for UK &amp; Ireland cinemas. It isn’t listed at ${esc(atYours())} yet.`
      : f.ukDate
        ? `It has a UK cinema date. No local screenings are announced yet.`
        : `There’s no current listing at ${esc(atYours())}.`;
    section = `<section class="fd-section" aria-labelledby="d-track-h"><div class="fd-panel">
      <h2 id="d-track-h" class="fd-h2">${title}</h2>
      <p class="fd-panel-p">${why}</p>
      ${hzRelease(f) >= todayIso() ? calendarButton() : ""}
      ${f.unidentified ? "" : `<p class="fd-alert-line">${!isOwner() ? guestLine : f.watched ? `${icon("star", "fd-star-on")}Starred. Showtime checks for UK dates and local tickets.` : `Star it, and Showtime tells you if it comes to ${esc(several() ? "ODEON" : data.cinema)}.`}</p>`}
    </div></section>`;
  }

  if (f.imax) section += `<section class="fd-section fd-imax" aria-labelledby="d-imax-h">
      <div><h2 id="d-imax-h" class="fd-h2" aria-label="IMAX 70mm"><svg viewBox="0 0 979 190" aria-hidden="true"><use href="#f-imax"/></svg>70mm</h2>
      <p class="fd-label">Cinemas that can project IMAX on film. Not every showing is on film, so check when you book.</p></div>
      <div id="d-imax"></div>
    </section>`;

  const about = f.synopsis || facts.length
    ? `<div class="fd-about">
          ${f.synopsis ? `<div class="fd-syn-wrap"><p id="d-syn" class="fd-syn" data-key="${esc(f.key)}" data-open="${synOpen}">${esc(f.synopsis)}</p><button type="button" class="fd-more" data-more aria-controls="d-syn" aria-expanded="${synOpen}" hidden>${synOpen ? "Less" : "More"}</button></div>` : ""}
          ${facts.length ? `<dl class="fd-facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>` : ""}
        </div>`
    : "";

  $("#d-body").innerHTML = `<div class="fd${scene ? " has-scene" : ""}">
  ${scene
    ? `<div class="fd-scene" aria-hidden="true"><img src="${esc(scene.src)}" srcset="${esc(scene.srcset)}" sizes="(max-width: 760px) 130vw, 100vw" alt="" decoding="async" fetchpriority="high"></div>`
    : `<div class="fd-backdrop" aria-hidden="true">${bg ? `<img src="${esc(bg)}" alt="" decoding="async">` : ""}</div>`}
  <div class="fd-wrap">
    <button type="button" class="fd-back" data-close>${icon("chevron", "fd-chev")}Back</button>
    <div class="fd-grid">
      <div class="fd-poster">${filmArt(f)}</div>
      <header class="fd-head">
        ${kicker}
        ${reKick}
        <h1 id="d-title" class="fd-title">${titleHtml(f)}${year}</h1>
        ${metaLine ? `<p class="fd-meta fd-big">${metaLine}</p>` : ""}
        <p class="fd-status">${statusBadge(st)}${st.sub ? `<span class="fd-meta">${esc(st.sub)}</span>` : ""}${tagMark(f)}${lastTag(f)}</p>
        ${data.scores && f.tmdbId && !following ? `<div id="d-scores"></div>` : ""}
      </header>
      <div class="fd-actions">${star}${trailer}${page}${f.watched || markOf(f) ? `<div class="fd-marks">${markControls(f)}</div>` : ""}</div>
      ${f.trailer ? `<a class="fd-trailer fd-only-d" href="${esc(f.trailer)}" target="_blank" rel="noopener">
        <span class="fd-trailer-art">${scene || bg ? `<img src="${esc(scene?.small ?? bg)}" alt="" decoding="async">` : ""}<span class="fd-play">${icon("play")}</span></span>
        <span class="fd-trailer-l">Watch the trailer${icon("arrow")}</span>
      </a>` : ""}
      <div class="fd-main">
        ${bookable ? section : ""}
        ${about}
        ${bookable ? "" : section}
      </div>
    </div>
  </div>
</div>`;
  clampSynopsis();
  renderCinemaFilter();
  if (bookable) renderTimes(f);
  if (f.imax) renderImax(f);
  renderScores(f);
}

const cinemaButton = (pop) => `<button type="button" class="cin-btn" data-cinemas="${pop}" aria-haspopup="true" aria-expanded="false" aria-controls="${pop}"><span class="l"></span>${icon("chevron")}</button>`;

// Three lines, with More only when there is more.
function clampSynopsis() {
  const syn = $("#d-syn");
  const more = $("#details [data-more]");
  if (!syn || !more) return;
  if (syn.dataset.open === "true") return void (more.hidden = false);
  more.hidden = syn.scrollHeight <= syn.clientHeight + 1;
}

// ---------- IMAX 70mm (its page, and the details sheet) ----------
// Cinemas further away that can project it. Their times come from memory, so they're kept
// apart from the local ones: a few days each, and only showings that still have seats.

const IMAX_TTL_MS = 10 * 60_000;
const IMAX_DAYS = 4;
const imaxTimes = new Map(); // film key -> {cinemas|error|loading, at}
const imaxOpen = new Set(); // "film key|cinema id" with every day showing

async function loadImax(f) {
  const hit = imaxTimes.get(f.key);
  if (hit && (hit.loading || Date.now() - hit.at < (hit.error ? 30_000 : IMAX_TTL_MS))) return;
  imaxTimes.set(f.key, { ...hit, loading: true });
  let next;
  try {
    const r = await fetch(`/api/imax?key=${encodeURIComponent(f.key)}`, { cache: "no-store" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    next = { cinemas: (await r.json()).cinemas };
  } catch {
    next = { cinemas: hit?.cinemas, error: true };
  }
  imaxTimes.set(f.key, { ...next, at: Date.now() });
  if ($("#details").open && state.detailsKey === f.key) renderImax(f);
}

function imaxCinema(f, c, site = "") {
  const coming = c.showtimes.filter((s) => Date.parse(s.startsAt) > Date.now());
  if (!coming.length) return "";
  const open = coming.filter((s) => !s.soldOut && s.bookUrl);
  const days = [...Map.groupBy(open, (s) => londonDay(Date.parse(s.startsAt)))];
  const id = `${f.key}|${c.id}`;
  const checked = londonDay(c.checkedAt);
  const all = imaxOpen.has(id) || days.length <= IMAX_DAYS + 1;
  const gone = coming.length - open.length;
  const soldOut = !gone ? "" : open.length ? `${plural(gone, "other showing")} ${gone === 1 ? "is" : "are"} sold out.`
    : coming.length === 1 ? "Its one showing is sold out." : `All ${coming.length} showings are sold out.`;
  return `<section class="fd-cin" aria-label="${esc(c.name)}">
      <div class="fd-cin-h"><h3>${cinemaMark(c)}</h3><span class="fd-label">${c.place ? `${esc(c.place)}<br>` : ""}Checked ${checked === londonDay(Date.now()) ? "today" : esc(shortDay(checked))}</span>${site}</div>
      <div class="fd-cin-t">
        ${days.length ? `<ul class="fd-imax-days">${(all ? days : days.slice(0, IMAX_DAYS)).map(([date, list]) => `<li><span class="fd-imax-day">${esc(relDay(date))}</span>${cinemaTimes(list.map((s) => ({ ...s, format: "Standard" })), longDay(date))}</li>`).join("")}</ul>` : ""}
        ${all ? "" : `<button type="button" class="btn btn-sm fd-chip" data-imax-all="${esc(c.id)}">Show ${days.length - IMAX_DAYS} more days</button>`}
        ${soldOut ? `<p class="fd-label">${soldOut}</p>` : ""}
      </div>
    </section>`;
}

function renderImax(f) {
  const el = $("#d-imax");
  if (!el) return;
  const hit = imaxTimes.get(f.key);
  loadImax(f);
  if (!hit?.cinemas) {
    el.innerHTML = hit?.error ? '<p class="fd-label" role="status">These times couldn’t be loaded just now.</p>' : '<div class="fd-sk fd-sk-row"></div>';
    return;
  }
  const html = hit.cinemas.map((c) => imaxCinema(f, c)).join("") || '<p class="fd-label">No more showings listed.</p>';
  if (el.dataset.html !== html) el.innerHTML = el.dataset.html = html;
}

// Shows the rest of a cinema's days, and carries on from the first one it revealed.
function allImaxDays(button, key, render) {
  const days = () => $(`${root} [aria-label="${CSS.escape(place)}"] .fd-imax-days > li:nth-child(${IMAX_DAYS + 1}) a`);
  const place = button.closest(".fd-cin").getAttribute("aria-label");
  const root = button.closest("#details") ? "#d-imax" : `#ix-films [data-imax-film="${CSS.escape(key)}"]`;
  imaxOpen.add(`${key}|${button.dataset.imaxAll}`);
  render();
  days()?.focus({ preventScroll: true });
}

async function loadImaxPage() {
  const hit = state.imax;
  if (hit && (hit.loading || Date.now() - hit.at < (hit.error ? 30_000 : IMAX_TTL_MS))) return;
  state.imax = { ...hit, loading: true };
  let next;
  try {
    const r = await fetch("/api/imax", { cache: "no-store" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    next = await r.json();
  } catch {
    next = { ...hit, error: true };
  }
  state.imax = { films: next.films, cinemas: next.cinemas, error: next.error, at: Date.now() };
  if (state.page !== "imax") return;
  keepPlace(renderImaxPage);
  const { film: key } = parseRoute(location.hash);
  if (key && !state.detailsKey && film(key)) openDetails(key); // an address naming a film only they have
}

function renderImaxPage() {
  loadImaxPage();
  const el = $("#ix-films");
  const { films, cinemas, error } = state.imax;
  let html;
  if (!films) {
    html = error ? '<p class="fd-label" role="status">These times couldn’t be loaded just now. <button type="button" class="link" data-action="retry-imax">Try again</button></p>' : '<div class="cp-sk"></div><div class="cp-sk"></div>';
  } else {
    const site = (c) => (c.url ? `<a class="ix-site" href="${esc(c.url)}" target="_blank" rel="noopener" aria-label="${esc(c.name)} website">Website${icon("arrow")}</a>` : "");
    const busy = new Set();
    const hidden = new Set(); // cinemas with something your settings leave out
    const rows = films.map((p) => {
      const f = film(p.key) ?? p;
      if (isHidden(f) && !f.watched) return p.cinemas.forEach((c) => hidden.add(c.id)), "";
      const at = p.cinemas.map((c) => {
        const times = imaxCinema(f, c, site(c));
        if (times) busy.add(c.id);
        return times;
      }).join("");
      const title = `${titleHtml(f)}${f.reRelease && f.originalYear ? ` <span class="film-year">${esc(f.originalYear)}</span>` : ""}`;
      return at && `<li class="ix-film" data-imax-film="${esc(p.key)}">
        <button type="button" class="ix-art" data-open="${esc(p.key)}" tabindex="-1" aria-hidden="true">${poster(f, "rl-thumb")}</button>
        <div class="ix-head"><h2><button type="button" data-open="${esc(p.key)}">${title}</button></h2>${scoreLine(f)}<span class="film-meta">${meta(f, 20)}</span></div>
        ${f.unidentified ? "" : favStar(f)}
        <div class="ix-at">${at}</div>
      </li>`;
    }).join("");
    const quiet = cinemas.filter((c) => !busy.has(c.id)).map((c) =>
      `<p class="cp-note">${hidden.has(c.id) ? `Everything on at ${esc(c.name)} is hidden by your settings.` : c.checkedAt ? `Nothing listed at ${esc(c.name)} right now.` : `${esc(c.name)} hasn’t been read yet.`} ${site(c)}</p>`).join("");
    html = `${rows ? `<ul>${rows}</ul>` : ""}${quiet}`;
  }
  if (el.dataset.html !== html) el.innerHTML = el.dataset.html = html;
}

$("#ix-films").addEventListener("click", (e) => {
  const rest = e.target.closest("[data-imax-all]");
  if (rest) allImaxDays(rest, rest.closest("[data-imax-film]").dataset.imaxFilm, renderImaxPage);
});

// ---------- review scores (details sheet) ----------

const SCORES_TTL_MS = 30 * 60_000;
// Each source in its own colours, the way a player app shows them. The marks fill whole
// pixels and are large enough for their lettering to read on an ordinary screen.
const SCORE_SOURCES = {
  imdb: { mark: "s-imdb", box: "0 0 38 20", cls: "h-5 w-[2.375rem]", name: "IMDb", show: (v) => v.toFixed(1), say: (v) => `${v.toFixed(1)} out of 10` },
  tomatoes: { box: "0 0 24 24", cls: "size-6", name: "Rotten Tomatoes critics", show: (v) => `${Math.round(v)}%`, say: (v) => `${Math.round(v)}%` },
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
          ([s, r]) => {
            const [open, close] = r.url ? [`<a href="${esc(r.url)}" target="_blank" rel="noopener" title="${s.name}: see the film’s page">`, "</a>"] : [`<span title="${s.name}">`, "</span>"];
            return `<li>${open}
  <svg class="${s.cls} shrink-0" viewBox="${s.box}" aria-hidden="true"><use href="#${s.mark ?? criticsMark(r.value, r.certified)[0]}"/></svg>
  <span class="fd-score" aria-hidden="true">${s.show(r.value)}</span>
  <span class="sr-only">${s.name} ${s.say(r.value)}${s.mark ? "" : `, ${criticsMark(r.value, r.certified)[1]}`}</span>
${close}</li>`;
          })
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

// The film's poster on the page itself: beside the control pressed, or in the part it was opened from.
function posterOnPage(key, near) {
  const open = `[data-open="${CSS.escape(key)}"] .poster`;
  const own = near && ($(".poster", near) ?? $(open, near.closest("li, article") ?? near));
  if (own) return own;
  const all = $$(open).filter((el) => !el.closest("dialog") && onScreen(el));
  return all.find((el) => el.closest("[data-zone]")?.dataset.zone === state.openedIn) ?? all[0];
}

// Opens a film with its poster travelling from the page. The card's picture stays behind the
// larger one until that has loaded. go() is the opening itself.
function showFilm(key, near, go) {
  if ($("#details").open) return go();
  if (near) state.openedIn = near.closest("[data-zone]")?.dataset.zone ?? null;
  const from = posterOnPage(key, near);
  const visible = onScreen(from);
  morph(from, () => {
    go();
    const to = $("#d-body .fd-poster");
    if (to && from?.currentSrc && from.naturalWidth) to.style.backgroundImage = `url("${CSS.escape(from.currentSrc)}")`;
    return visible ? to : null;
  });
}

// And back again. A poster scrolled out of sight stays put, and the page just fades.
function hideFilm(stillWanted = () => true) {
  const key = state.detailsKey;
  const from = $("#d-body .fd-poster");
  const visible = onScreen(from);
  morph(from, () => {
    if (!stillWanted()) return null;
    $("#details").close();
    return visible && key ? posterOnPage(key) : null;
  });
}

// ---------- showtimes (details sheet and next showings) ----------

const TIMES_TTL_MS = 3 * 60_000;
const FORMAT_ORDER = ["Dolby Cinema", "IMAX", "iSense", "Infinity Vision", "Laser", "Standard"];
// Whether a showing's seats are still on their way. Other cinemas' come with the times.
const seatsPending = (s) => (s.venue ?? "odeon") === "odeon" && (!state.seats.get(s.id) || state.seats.get(s.id).loading);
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
  if (s.venue && s.venue !== "odeon") return { text: "Seats not published", unknown: true };
  const pending = seatsPending(s);
  return { text: pending ? "Checking seats" : "", pending };
}

const SEATS_TTL_MS = 2 * 60_000;
const SEATS_RETRY_MS = 30_000;
const SEAT_BATCH = 3; // as many as the server asks ODEON for at once
const seatsStale = ({ id, bookUrl, soldOut, venue = "odeon" }) => {
  if (venue !== "odeon") return false;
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
    if (!wanted() || tries <= 1 || !showings.some((s) => (s.venue ?? "odeon") === "odeon" && s.bookUrl && !s.soldOut && !state.seats.get(s.id)?.v)) return;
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
  const label = [`${time}${end ? `, until ${end}` : ""}`, several() && cinemaOf(s.venue)?.name, s.format, a.text, ...tags, s.screen, day].filter(Boolean);
  return `<li data-sid="${esc(s.id)}"><button type="button" class="${cls}" data-showtime="${esc(s.id)}" aria-pressed="${on}" aria-label="${esc(label.join(", "))}"${a.off ? ' aria-disabled="true"' : ""} tabindex="${s.id === active ? 0 : -1}">
  <span class="fd-s">${time}</span>
  ${end ? `<span class="fd-e">until ${end}</span>` : ""}
  ${a.unknown ? "" : meter(pct, a.pending)}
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
    const cinema = several() ? cinemaOf(selected.venue) : null;
    title = `${esc(relDay(state.timesDay))} ${londonTime(selected.startsAt)}, ${esc(cinema?.short ?? selected.format)}`;
    sub = [cinema && selected.format !== "Standard" && esc(selected.format), selected.endsAt && `Until ${londonTime(selected.endsAt)}`, a.text && (a.few ? `<span class="fd-few">${esc(a.text)}</span>` : esc(a.text)), selected.screen && esc(selected.screen)]
      .filter(Boolean)
      .join(GAP);
    cta = `${calendarButton(true)}<a class="btn btn-p" href="${esc(selected.bookUrl)}" target="_blank" rel="noopener">Book at ${esc(cinema?.short ?? "ODEON")}${arrow}</a>`;
  } else if (fallback && f.url && (!several() || f.at?.odeon)) {
    title = "Book on ODEON";
    sub = "Every showing and seat on ODEON’s site";
    cta = `<a class="btn btn-p" href="${esc(f.url)}" target="_blank" rel="noopener">View on ODEON${arrow}</a>`;
  } else {
    title = "Choose a time";
    sub = several() ? "Then book on the cinema’s own site" : "Then pick seats on ODEON";
    cta = `<button type="button" class="btn btn-p" disabled>Book${several() ? "" : " at ODEON"}${arrow}</button>`;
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
  // The chosen cinemas only, unless none of them has it.
  const chosen = chosenCinemas();
  const mine = chosen && hit.data.days.map((d) => ({ ...d, showtimes: d.showtimes.filter((s) => chosen.has(s.venue)) })).filter((d) => d.showtimes.length);
  const days = mine?.length ? mine : hit.data.days;
  const { more, missing, failed } = hit.data;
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
      const places = new Set(d.showtimes.map((s) => s.venue)).size;
      const count = places > 1 ? `${places} cinemas` : d.date === today ? `${left} left` : plural(d.showtimes.length, "time");
      const sel = d === day;
      return `<button type="button" role="tab" id="d-day-${esc(d.date)}" class="fd-day" data-times-day="${esc(d.date)}" aria-selected="${sel}" aria-controls="d-times-list" tabindex="${sel ? 0 : -1}">
      <span class="l">${esc(relDay(d.date))}</span><span class="n">${count}</span>
    </button>`;
    })
    .join("")}</div>`;

  const every = day.showtimes;
  const shared = (list) => new Set(Object.keys(FEATURES).filter((x) => list.length && list.every((s) => s.features.includes(x))));
  const common = shared(every);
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
  // Several cinemas: each gets its logo once, then its times by format.
  const byFormat = (all, same, quiet) => formats.filter((fm) => all.some((s) => s.format === fm)).map((fm) => {
    const list = all.filter((s) => s.format === fm);
    return `<div class="fd-fmt" role="group" aria-label="${esc(fm)}">
      ${quiet ? "" : `<p class="fd-fmt-h">${formatMark(fm)}<span class="fd-meta">${plural(list.length, "showing")}</span></p>`}
      <ul class="fd-times">${list.map((s) => showtimeTile(s, longDay(day.date), same, active)).join("")}</ul>
    </div>`;
  }).join("");
  const groups = !several() ? byFormat(visible, common) : state.data.cinemas.map((c) => {
    const own = visible.filter((s) => s.venue === c.id);
    if (!own.length) return "";
    const same = shared(own);
    const single = new Set(own.map((s) => s.format)).size === 1;
    return `<section class="fd-cin" aria-label="${esc(c.name)}">
      <div class="fd-cin-h"><h3>${cinemaMark(c)}</h3>
        ${single && own[0].format !== "Standard" ? `<span class="fd-cin-f">${formatMark(own[0].format)}</span>` : ""}
        ${same.size ? `<span class="fd-cin-i">${[...same].map((x) => `<span title="${FEATURES[x][1]}">${icon(FEATURES[x][0])}<span class="sr-only">${FEATURES[x][1]}</span></span>`).join("")}</span>` : ""}
        ${c.stale ? `<span class="fd-label">Times from ${clock(c.checkedAt)}</span>` : ""}
      </div>
      <div class="fd-cin-t">${byFormat(own, same, single)}</div>
    </section>`;
  }).join("");
  if (seatsOnly && patchTiles(el, groups)) return;
  const access = offerAccess
    ? `<button type="button" class="btn btn-sm fd-chip" data-times-access="toggle" aria-pressed="${!!state.timesAccess}" title="Subtitled, audio-described and relaxed showings">${icon("captions")}Accessible screenings</button>`
    : "";
  const always = common.size && !several()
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
    ${missing?.includes("odeon") ? '<p class="fd-label" role="status">ODEON’s times couldn’t be loaded just now.</p>' : ""}
    ${failed ? `<p class="fd-label" role="status">ODEON’s times for ${esc(failed.length > 2 ? `${failed.length} dates` : failed.map(shortDay).join(" and "))} couldn’t be loaded just now.</p>` : ""}
    ${chosen && !mine.length ? '<p class="fd-label">Not at the cinemas you’ve chosen, so these are the others.</p>' : ""}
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
  const rest = e.target.closest("[data-imax-all]");
  if (rest) {
    const f = film(state.detailsKey);
    return allImaxDays(rest, f.key, () => renderImax(f));
  }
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
  const owner = isOwner();
  for (const el of $$("#settings [data-owner]")) el.hidden = !owner;
  $("#s-listings-h").textContent = owner ? "Alerts and listings" : "Listings";
  $("#s-listings-scope").textContent = owner ? "Saved on your server, so every device shares them." : "Saved in this browser only.";
  $("#s-login").hidden = !d.login;
  $("#sign-in").hidden = owner;
  $("#s-login-h").textContent = owner ? "Signed in" : "Sign in";
  $("#s-login-scope").textContent = owner
    ? "Your stars and settings are on the server, and your stars send Discord alerts."
    : "You’re browsing as a guest. Your stars stay in this browser and send no alerts. Only Showtime’s owner needs the password.";
  $("#s-alertAll").checked = d.alertAll;
  $("#uk-alert-setting").hidden = !owner || !d.discovery;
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
    await save("/api/settings", { [name]: value });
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

const GUEST_STARRED = "Starred. It’s in your favourites in this browser.";
async function setWatched(key, watched, trigger) {
  const f = film(key);
  if (!f || state.saving.has(key)) return;
  const undo = trigger.closest("#toasts .alert");
  state.saving.add(key);
  if (f.status === "following") {
    trigger.disabled = true;
    try {
      await save("/api/watch", { key, watched }, f);
      if (watched && !undo) popcorn(trigger);
      if (!watched) {
        unstarred.set(key, { ...f, watched: false });
        toastUnstarred(f);
      } else if (undo) undo.dismiss?.();
      else toast(!isOwner() ? GUEST_STARRED : "Starred. Showtime checks for UK dates and local tickets.");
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
      if (state.page === "cinemas") renderCinemas();
      if (state.page === "imax") renderImaxPage();
    }, trigger);
    if ($("#details").open && state.detailsKey === key) {
      renderDetails();
      $("#d-body [data-star]")?.focus({ preventScroll: true });
    }
  };
  if (watched && !undo) popcorn(trigger);
  apply(watched);
  if (watched && !undo) swell(trigger.isConnected ? trigger : $("#d-body [data-star]"));
  if (watched && !undo) {
    if (!isOwner()) toast(GUEST_STARRED);
    else if (f.status === "bookable") {
      if (several() && !f.at?.odeon) toast("Starred. Discord will ping you when it’s bookable at ODEON.");
      else toast(`Starred. It’ll be in weekly times messages.${GAP}<a class="link font-semibold" href="${esc(f.url)}" target="_blank" rel="noopener">Book now</a>`, "", { action: true });
    } else toast("Starred. Discord will ping you when it’s bookable.");
  }
  try {
    await save("/api/watch", { key, watched }, f);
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
  booked: (f) => `Marked ${esc(f.title)} booked.${isOwner() ? " No final-week reminder for it." : ""}`,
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
    await save("/api/mark", { key, state: to || null }, f);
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

// The cinema filter: nothing ticked means all of them. It's a popover so it isn't clipped by
// the scrolling filter row on a phone, and Escape or a press elsewhere closes it.
try {
  const saved = JSON.parse(localStorage.getItem("showtime.cinemas"));
  if (Array.isArray(saved)) state.cinemas = saved.filter((id) => typeof id === "string");
} catch {}
function setCinemas(ids) {
  state.cinemas = ids.length && ids.length < state.data.cinemas.length ? ids : null;
  try { localStorage.setItem("showtime.cinemas", JSON.stringify(state.cinemas)); } catch {}
  renderCinemaFilter();
  if (state.detailsKey) {
    state.timesDay = state.screening = null;
    renderTimes(film(state.detailsKey));
  }
  if (state.page !== "films") return;
  renderTimeline();
  if (!state.detailsKey) scrollListingsIntoView();
}
function openCinemas(button) {
  const pop = document.getElementById(button.dataset.cinemas);
  if (pop.matches(":popover-open")) return pop.hidePopover();
  pop.showPopover();
  const at = button.getBoundingClientRect();
  // Under the button, lined up with whichever of its edges leaves the menu on screen.
  const room = document.documentElement.clientWidth - pop.offsetWidth - 12;
  const left = at.left <= room ? at.left : Math.min(at.right - pop.offsetWidth, room);
  const below = at.bottom + 6;
  pop.style.left = `${Math.max(12, left)}px`;
  pop.style.top = `${Math.max(12, Math.min(below, innerHeight - pop.offsetHeight - 12))}px`;
  $("input:checked", pop)?.focus({ preventScroll: true });
}
for (const pop of $$(".cin-pop")) {
  pop.addEventListener("toggle", (e) => {
    for (const b of $$(`[data-cinemas="${pop.id}"]`)) b.setAttribute("aria-expanded", String(e.newState === "open"));
  });
  pop.addEventListener("change", (e) => {
    const id = e.target.dataset.cinema;
    const now = [...(chosenCinemas() ?? [])];
    pop.dataset.sig = ""; // the ticks changed under the markup
    setCinemas(!id ? [] : now.includes(id) ? now.filter((x) => x !== id) : [...now, id]);
  });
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
  const other = `Use ${light ? "dark" : "light"} theme`;
  $("#flip-theme").setAttribute("aria-label", other);
  $("#flip-theme").title = other;
  $("#flip-theme use").setAttribute("href", light ? "#i-moon" : "#i-sun");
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
try { state.popular = localStorage.getItem("showtime.popular") === "true"; } catch {}
systemLight.addEventListener("change", applyPreferences);
// The button at the top goes between light and whichever dark theme was last in use.
let darkTheme = "dark";
try { if (localStorage.getItem("showtime.dark") === "black") darkTheme = "black"; } catch {}
if (preferences.theme === "black") darkTheme = "black";
$("#flip-theme").addEventListener("click", () => {
  const light = document.documentElement.dataset.theme === "guide-light";
  if (!light) {
    darkTheme = preferences.theme === "black" ? "black" : "dark";
    try { localStorage.setItem("showtime.dark", darkTheme); } catch {}
  }
  $("#theme").value = light ? darkTheme : "light";
  savePreference("theme", $("#theme").value);
});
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
state.cinema = initialRoute.cinema ?? null;
state.q = initialRoute.q;
$("#q").value = state.q;
$("#clear-q").classList.toggle("hidden", !state.q);
if (state.q) $("#toggle-search").setAttribute("aria-expanded", "true");
let closingFromHistory = false;

function currentRoute(filmKey = state.detailsKey) {
  const films = state.page === "films";
  return {
    page: state.page,
    period: films && !state.q.trim() ? state.period : null,
    q: films ? state.q.trim() : "",
    film: filmKey ?? null,
    cinema: state.cinema,
  };
}
function writeRoute(mode, filmKey) {
  const hash = formatRoute(currentRoute(filmKey));
  if (location.hash === hash) return;
  const url = hash || location.pathname + location.search;
  if (mode === "push") history.pushState(filmKey ? { film: filmKey } : {}, "", url);
  else history.replaceState(history.state, "", url);
}

const pageId = () => ({ settings: "#settings", cinemas: "#cinemas-page", imax: "#imax-page" })[state.page] ?? "#main";
function goPage(page, push = true) {
  if (!PAGES.includes(page)) return;
  const changed = state.page !== page;
  state.page = page;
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
  $(pageId()).focus({ preventScroll: true });
}

function applyRoute(route, swiped = false) {
  if (route.page === "cinemas" && route.cinema && route.cinema !== state.cinema) Object.assign(state, { cinema: route.cinema, cinemaDay: null });
  if (route.page !== state.page || (!route.q && state.q)) goPage(route.page, false);
  else if (route.page === "cinemas" && state.data) renderTimeline();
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
    const here = () => parseRoute(location.hash).film === route.film;
    const go = () => here() && openDetails(route.film);
    if (state.detailsKey !== route.film && film(route.film)) swiped ? go() : showFilm(route.film, null, go);
  } else if ($("#details").open) {
    const leave = () => !parseRoute(location.hash).film && $("#details").open && (closingFromHistory = true);
    if (!swiped) hideFilm(leave);
    else if (leave()) $("#details").close();
  }
}
// A swipe back has already moved the page across: don't move it twice.
window.addEventListener("popstate", (e) => applyRoute(parseRoute(location.hash), e.hasUAVisualTransition));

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
    if (e.target instanceof HTMLDialogElement) hideFilm();
    return;
  }
  if (t.hasAttribute("data-skip")) {
    e.preventDefault();
    return $(pageId()).focus();
  }
  if (t.hasAttribute("data-dismiss")) return t.closest(".alert")?.dismiss?.();
  if (!t.closest(".fv-menu")) closeMenus();
  if (t.dataset.cinemas) return openCinemas(t);
  if (t.hasAttribute("data-all-cinemas")) return setCinemas([]);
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
    const place = showing?.venue && showing.venue !== "odeon" ? cinemaOf(showing.venue)?.name : null;
    return download(calendarEvent(f, showing, place ?? state.data.cinema), "text/calendar", "showtime.ics");
  }
  if (t.dataset.page) return goPage(t.dataset.page);
  if (t.id === "toggle-search") {
    const open = t.getAttribute("aria-expanded") === "true";
    if (open && state.q) setQuery($("#q").value = "");
    return toggleSearch(!open);
  }
  if (t.dataset.open) {
    if (!film(t.dataset.open)) return;
    const { open: key, day } = t.dataset;
    return showFilm(key, t, () => {
      const wasOpen = $("#details").open;
      if (day && state.detailsKey !== key) Object.assign(state, { detailsKey: key, screening: null, timesAccess: false });
      if (day) state.timesDay = day; // from a cinema's day to the same day on the film's page
      openDetails(key);
      writeRoute(wasOpen ? "replace" : "push", key);
    });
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
  if (t.hasAttribute("data-close")) return hideFilm();
  if (t.dataset.cinemaPage) return pickCinema(t.dataset.cinemaPage);
  if (t.dataset.cinemaDay) {
    state.cinemaDay = t.dataset.cinemaDay;
    renderProgramme();
    return loadProgramme();
  }
  if (t.dataset.action === "retry-imax") {
    state.imax = null;
    return renderImaxPage();
  }
  if (t.dataset.action === "retry-programme") {
    state.programmes.delete(programmeKey());
    renderProgramme();
    return loadProgramme();
  }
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
  if (t.id === "popular") {
    state.popular = !state.popular;
    try { localStorage.setItem("showtime.popular", String(state.popular)); } catch {}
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
  if (e.key === "Enter" && !state.search?.loading) explore("search");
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

$("#details").addEventListener("cancel", (e) => {
  if (e.target !== e.currentTarget) return;
  e.preventDefault(); // Escape leaves the way Back does
  hideFilm();
});
$("#details").addEventListener("close", () => {
  if (closingFromHistory) closingFromHistory = false;
  else if (history.state?.film) history.back();
  else if (parseRoute(location.hash).film) writeRoute("replace", null);
  // Return focus to the row that opened the sheet, even if a refresh replaced it.
  const key = state.detailsKey;
  state.detailsKey = null;
  if (document.activeElement === document.body && key) {
    const row = `[data-open="${CSS.escape(key)}"]`;
    // Another page's rows may still be there, hidden.
    $$(`#timeline ${row}, #starred ${row}, #ix-films h2 ${row}`).find((el) => el.checkVisibility())?.focus({ preventScroll: true });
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

// ---------- the owner's login ----------

$("#sign-in").addEventListener("submit", async (e) => {
  e.preventDefault();
  const field = $("#password");
  const button = $("#sign-in button");
  const error = $("#sign-in-error");
  error.textContent = "";
  button.disabled = true;
  try {
    await post("/api/login", { password: field.value });
    field.value = "";
    await changeWho("Signed in.");
  } catch (err) {
    error.textContent = `${err.message}.`;
    field.select();
    field.focus();
  } finally {
    button.disabled = false;
  }
});
$("#sign-out").addEventListener("click", async () => {
  try {
    await post("/api/logout", {});
    await changeWho("Signed out.");
  } catch (err) {
    toast(`Couldn't sign out: ${esc(err.message)}`, "error");
  }
});
async function changeWho(said) {
  unstarred.clear(); // Undo belongs to whoever unstarred it
  state.imax = null; // keyed by their stars
  imaxTimes.clear();
  await load();
  $("#s-login-h").focus({ preventScroll: true });
  toast(said);
}

// Posters still downloading fade in when they arrive; cached ones show at once.
function settleImages(root) {
  for (const img of $$("img.poster, .fd-scene img", root)) if (!img.complete) img.classList.add("is-loading");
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
    if (img.parentElement?.classList.contains("fd-scene")) {
      // One size failing isn't the picture failing: try the plain one, then do without.
      if (img.srcset) return img.removeAttribute("srcset");
      img.closest(".fd").classList.remove("has-scene");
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
