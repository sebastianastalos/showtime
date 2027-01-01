# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One person (the owner), who may share the page with a few friends as guests. Opens the watchlist page on a PC and on a phone, in no single dominant setting, with a dark default and an optional device theme. Arrives either knowing a title they've heard about (e.g. a new release like Werwulf) and wanting to star it fast, or curious about what's coming, especially re-releases of older films, which are easy to miss.

## Product Purpose

Showtime watches one ODEON cinema (set by `CINEMAS`) and posts to Discord when a film first becomes bookable there. The web page is the planning surface: find upcoming films and star the ones worth an alert. Showtime links to the ODEON seat picker and sends alerts to Discord. Success means finding and starring a film in seconds, and trusting that the alert will come.

## Positioning

A personal tripwire on one cinema's own listings, not a film database or a cinema chain's storefront. It knows what is coming *to this cinema* (from ODEON's catalogue and screening dates) and fires exactly once when tickets appear, including for re-releases that get little promotion.

## Operating Context

- Runs as a container on a home NAS. The page is reached over Tailscale via Caddy at a private subdomain. An optional password separates the owner from guests, such as friends it's shared with: guests browse, and their stars stay in their own browser and never alert.
- The checker polls every 5 minutes, or every minute when ODEON usually releases next week's times, and Discord is where alerts land.
- The page is used occasionally, every week or two, plus after hearing about a film.

## Capabilities and Constraints

- Data comes from ODEON's Vista API: film catalogue (title, release date, runtime, certificate, synopsis, trailer URL, poster) and per-cinema screening dates.
- Film states: upcoming (no screenings at this cinema yet), bookable (screenings exist), watched (starred). The owner can also mark a starred film Booked (a label, and no final-week alert); a starred film whose run ended a week ago is filed under Past.
- Starring an already-bookable film offers "Book now" instead of an alert, since there is nothing to wait for.
- Settings: also alert for every other new film (default off: only starred films alert), and the ignore list for opera, ballet and theatre broadcasts.
- Built as a static page served by the Node container, styled with DaisyUI (Tailwind) compiled at image build time. It makes no runtime CDN calls under a strict CSP, and poster images come from ODEON and TMDB.
- TMDB provides original years, film search and UK cinema dates. Films with only a UK date sit in Upcoming, marked as not at your cinemas yet.
- A film followed before ODEON lists it is saved by TMDB ID. A new UK date can trigger an early update. Booking alerts require screenings at the selected cinema.
- Other local cinemas, listed in a private file, are shown beside ODEON with their own times, seats and booking links. Each film appears once. A Cinemas page maps them and lists one cinema's films by day. Alerts follow ODEON only. Distributor schedules are supporting information: never infer ticket availability from them. The release log (`releases.jsonl`) is kept for later analysis, not shown on the page.

## Brand Commitments

- Name: "Showtime".
- No ODEON or other cinema-chain branding or lookalike styling. A cinema's logo, in its own colours, only labels that cinema.

## Evidence on Hand

Live ODEON catalogue (about 150 films, about 55 upcoming at any time) with posters from `vwc.odeon.co.uk/CDN`. Display review scores only when a configured source returns them.

## Product Principles

1. **Clean, never overloaded.** Show what's needed to decide whether to star a film; leave out anything else, such as cast lists or reviews.
2. **Two ways in, both fast.** Search for a known title, or browse the release timeline.
3. **Re-releases are first-class.** Old films returning to the big screen must be easy to spot.
4. **Trust the tripwire.** Make it obvious which films are starred, their state, and that checks are running.
5. **Hand off, don't duplicate.** Booking belongs to the ODEON app and alerts to Discord.

## Accessibility & Inclusion

WCAG AA contrast in both themes, full keyboard use on desktop, 44px touch targets on phone, and reduced-motion respected.
