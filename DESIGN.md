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
  awaiting: "#7f8b97"
  tracking: "#7f8b97"
  warn: "#e3b25a"
---

# Showtime

The posters carry the colour. Keep controls quiet, titles in sentence case
and information close to the film it describes. Reserve a filled primary
button for the next action, such as booking a selected screening.

## Typography and surfaces

Use the self-hosted Instrument Sans variable font with tabular numerals.
Use regular for body text, medium for interactive labels and card titles,
and semibold for headings. Keep labels legible down to phone widths.

Sizes are rem tokens on `html { font-size: 100% }`, so a larger browser text
setting scales the whole page. Check layouts at 200% text. Don't add sizes
outside the scale.

| Token | Size | Use |
| --- | --- | --- |
| `--fs-display` | 2.75rem, 2rem on phones | Film title, featured re-release |
| `--fs-title` | 1.75rem | Page titles; the film title on phones |
| `--fs-section` | 1.375rem, 1.25rem on phones | Every section heading |
| `--fs-subhead` | 1.0625rem | Group headings, large card titles |
| `--fs-body` | .9375rem | Body copy, card titles |
| `--fs-ui` | .875rem | Controls |
| `--fs-meta` | .8125rem | Metadata and status |
| `--fs-micro` | .71875rem | Capitals only: tags, format names, bottom navigation |

The default is charcoal. Settings also offers black, light and system
themes. Use the semantic variables in `src/ui/input.css` so text, surfaces
and booking states adapt together. daisyUI's colour tokens map onto these
variables. Use `--text-3` only on the page and raised surfaces. Use
`--text-2` on overlays.

Radii are `--r-xs` (4px) for tags, `--r-sm` (6px) for posters and
thumbnails, `--r-md` (8px) for buttons and `--r-lg` (12px) for panels. Use
thin rules between rows. Restrict blurred artwork to film details and the
featured re-release.

## Shared primitives

Feature stylesheets lay these out but don't restyle them.

| Class | Use |
| --- | --- |
| `.btn` | Outlined button. Add `.btn-p` for the one filled next action, `.btn-g` for a quiet link-like button, `.btn-sm` for row actions and `.btn-icon` for icon-only buttons. Use `aria-disabled` for actions that can't happen yet. |
| `.star` | Star toggle with a stable "Star <title>" label and `aria-pressed`. On artwork, add `.star-over` for a dark disc. It is always visible as an outline. |
| `.seg` | Segmented control. The selected button gets a fill plus a hairline ring. Counts sit in `.n`. Add `.seg-icon` for icon-only controls. Layout toggles read grid, then list. |
| `.st`, `.st-now`, `.st-sale`, `.st-await`, `.st-track` | Booking status: a dot or ring with text. |
| `.tag-new` | The one "new" tag, in small capitals on a blue tint. |
| `.tag-last` | Amber "Last showing Tue" when a film's final local showing is today or tomorrow and the cinema lists later dates for other films. |
| `.tag-mark` | "Booked", the owner's own mark: neutral outline with a tick, so it never reads as a booking state. |
| `.seat-meter` | How full a showing is. It turns amber under `.few` or `.low`. |
| `.bbfc`, `.bbfc-text` | 20px certificate icon. TBC and unknown ratings get an outlined text chip of the same size. |

Use the word Star everywhere: Star, Unstar and Starred. The page is still
called Favourites. Every unstar offers Undo in a toast that stays at least
ten seconds and pauses while pointed at or focused. Toasts are also
announced through a permanent live region.

## Navigation and browsing

Desktop uses a sticky header with the configured cinema, primary navigation,
search, last check and settings. At 760px and below use a one-row header
(name, check status, search), expandable search and persistent bottom
navigation. On phones only the filter row stays pinned under the header; the
modes scroll away. On short landscape screens only the header stays sticky. A film
opens in a full-screen dialog with its own Back control and booking bar.

The address holds the page, the Films period or search and an open film,
for example `#films/upcoming`, `#films/2027-01`, `#films?q=dune` and
`#favourites/film/<key>`. Reload, Back and Forward restore the view. Closing
a film goes back. Changing period or filter replaces the entry rather than
adding one.

The main wrapper has a maximum width of 1360px including side gutters of
40px, 24px on tablets and 16px on phones, and never less than the device
safe area. Lists and Favourites rows stop at 880px. At standard density,
use a minimum 178px poster width, 22px between columns and 40px between
rows. Phones keep two columns. Use a 2:3 poster area, a typeset fallback
and a two-line title.

Showing now and Upcoming are the two primary modes, set as a pair of headings
with counts: the current one bright and semibold, the other dimmed, with no
underline. Under Upcoming, a quieter row of months narrows the list. Month
counts are subsets of Upcoming, and a month uses the same words as its heading.
Re-releases is one on/off button beside the layout toggle. Months, Re-releases
and `.seg` share one selected look: a fill plus a hairline ring. Search and the
re-release filter span months.
Horizontal strips fade at whichever edge has more to scroll.

Posters load at the size the screen needs. ODEON's comes first; TMDB's replaces one
missing or under 300px wide.

Don't separate text with middle dots. Facts that read as a phrase use words or a
comma ("12 films, 3 on sale"); separate facts on one line get a wide gap
(`GAP`), as in "1h 40m  Next Thu". Discord messages follow the same rule.

Showing now lists what leaves soonest first. A showing film's card gives the
next day you can see it and "Showing until", never its old release date.
When no local title matches a search, TMDB is searched once typing pauses.

## Favourites and booking state

Keep the home strip compact and horizontally scrollable. Films that are
showing lead, each with its next two or three times and seat meters, so one
tap opens ODEON's seat picker. The full page has booking filters (empty ones
hidden), a highlight for newly available tickets, a ten-week timeline and
grouped rows. Use colour, shape and text together.

Starred films can be marked Booked: on the film page under the main actions,
and in each Favourites row's More menu (⋯). "Mark booked" is a `.btn-sm`
toggle with `aria-pressed`, followed by Clear once it is set. Every change
offers Undo in a toast, like unstarring. Booked adds a `.tag-mark` wherever
the film appears. A starred film whose run here ended a week or more ago
moves out of the strip and the main list into a collapsed Past group, without
a mark. It keeps its star, so a new run brings it back.

| State | Treatment | Evidence |
| --- | --- | --- |
| Showing now | Green dot | Released and listed with local screenings |
| Tickets on sale | Blue dot | Upcoming local film with screenings |
| Awaiting tickets | Neutral hollow ring | Local listing without times |
| Not at your cinema yet | Neutral dashed ring | Starred before a local listing |
| Speculative | Dashed ring and greyscale artwork | Possible return without an announced date |

Amber is reserved for scarcity: few seats and last showings. Use an amber
seat meter below 20 seats or from 88% sold. Show the remaining count where
available. Mark sold-out and started performances `aria-disabled`. Never
infer availability from missing seat data, another venue or an anniversary.

On a bookable film's page, showtimes come first. Day tabs, then one group
per format with its mark shown once. Choosing a time fills the booking bar,
for example "Today 19:15, Laser", and Book is two Tab presses away. The bar
stays in view at every size while the showtimes are on screen. The
synopsis is clamped to three lines with a More toggle. "Dates added from"
appears once above the day tabs.

## Discovery

Separate announced dates and nearby listings from possible returns. Each section states its source once in its header, and
section jump links show counts. A card for a film already listed locally
gets a star on its poster. Anything else gets Find, which searches. A
poster identified later only adds the star, so the action never swaps under
the reader. Distributor credits belong on the film page and in the featured
re-release. A UK date alone cannot establish local ticket availability.

## Interaction and maintenance

- Support keyboard navigation, a visible focus ring, Escape and browser Back.
  "/" opens search only when focus isn't in a control.
- Under `pointer: coarse`, keep touch targets at least 44px and account for
  device safe areas.
- Under forced colours, selected states keep a visible border.
- Respect reduced motion and use short transitions for feedback.
- Check long titles, missing images, sparse and crowded timelines, network
  errors, 200% text and both light and dark text contrast.
- Keep venue details in runtime data. Never copy prototype fixtures into
  production.
- Build the shared CSS with `npm run build:css`. The feature styles are in
  `src/ui/favourites.css`, `src/ui/horizon.css` and `src/ui/film.css`.
