---
name: Showtime
description: A poster-led cinema guide with favourites, live screening times and upcoming releases.
colors:
  background: "#14181c"
  raised: "#1a1f24"
  hover: "#1d2329"
  overlay: "#232a31"
  line: "#22292f"
  border: "#2f373f"
  text: "#e9edf0"
  secondary: "#a3adb8"
  caption: "#7f8b97"
  now: "#5ccf8a"
  sale: "#7ab4ff"
  awaiting: "#e3b25a"
  tracking: "#a3adb8"
---

# Showtime

The posters carry the colour. Keep controls quiet, titles in sentence case
and information close to the film it describes. Reserve a filled primary
button for the next action, such as booking a selected screening.

## Typography and surfaces

Use the self-hosted Instrument Sans variable font with tabular numerals.
Use regular for body text, medium for interactive labels and card titles,
and semibold for headings. Keep labels legible down to phone widths.

| Role | Desktop | Phone |
| --- | --- | --- |
| Page or film title | 44px | 32px |
| Featured title | 32px | 28px |
| Section heading | 22px | 20px |
| Card title | 15.5px | 15px |
| Body | 15px | 15px |
| Controls | 14px | 14px |
| Metadata | 13.5px | 13px |

The default is charcoal. Settings also offers black, light and system
themes. Use the semantic variables in `src/ui/input.css` so text, surfaces
and booking states adapt together. Use 4px radii on badges, 6px on posters,
8px on buttons and 12px on panels. Use thin rules between rows. Restrict
blurred artwork to film details and the featured re-release.

## Navigation and browsing

Desktop uses a sticky header with the configured cinema, primary navigation,
search, last check and settings. At 760px and below use a compact header,
expandable search and persistent bottom navigation. A film opens in a
full-screen dialog with its own Back control and booking bar.

The main wrapper has a maximum width of 1360px including 40px side gutters.
Reduce gutters to 24px on tablets and 16px on phones. At standard density,
use a minimum 178px poster width, 22px between columns and 40px between
rows. Phones keep two columns. Use a 2:3 poster area, a typeset fallback
and a two-line title. Keep star controls visible for favourites, on touch
devices and during keyboard focus.

Showing now, Upcoming and individual months share an underlined tab strip.
Search and the re-release filter span months. The poster grid and compact
list share the same film actions. Preserve the selected layout when moving
between Films and On the horizon.

## Favourites and booking state

Keep the home strip compact and horizontally scrollable. The full page has
booking filters, a highlight for newly available tickets, a ten-week
timeline and grouped rows. Use colour, shape and text together.

| State | Treatment | Evidence |
| --- | --- | --- |
| Showing now | Green dot | Released and listed with local screenings |
| Tickets on sale | Blue dot | Upcoming local film with screenings |
| Awaiting tickets | Amber ring | Local listing without times |
| Tracking | Dashed ring | Followed before a local listing |
| Speculative | Dashed ring and greyscale artwork | Possible return without an announced date |

Use an amber seat meter below 20 seats or from 88% sold. Show the remaining
count where available. Disable sold-out and started performances. Never
infer availability from missing seat data, another venue or an anniversary.

## Discovery

Separate announced dates and nearby listings from possible returns and
past patterns. Keep distributor credits and venue links visible. Only a
confident edition match can turn a programme search into a direct follow.
A UK date alone cannot establish local ticket availability.

## Interaction and maintenance

- Support keyboard navigation, a visible focus ring, Escape and browser Back.
- Keep touch actions at least 44px high and account for device safe areas.
- Respect reduced motion and use short transitions for feedback.
- Check long titles, missing images, sparse and crowded timelines, network
  errors and both light and dark text contrast.
- Keep venue details in runtime data. Never copy prototype fixtures into
  production.
- Build the shared CSS with `npm run build:css`. The feature styles are in
  `src/ui/favourites.css`, `src/ui/horizon.css` and `src/ui/film.css`.
