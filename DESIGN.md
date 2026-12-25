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
and semibold for headings. Keep labels legible down to phone widths. Never set text in
capitals, and never change its weight on hover or selection.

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
| `--fs-micro` | .71875rem | Bottom navigation and the "/" key only |

The default is charcoal. Settings also offers black, light and system
themes. Use the semantic variables in `src/ui/input.css` so text, surfaces
and booking states adapt together. daisyUI's colour tokens map onto these
variables. Use `--text-3` only on the page and raised surfaces. Use
`--text-2` on overlays.

Radii are `--r-xs` (4px) for tags, `--r-sm` (6px) for posters and
thumbnails, `--r-md` (8px) for buttons and `--r-lg` (12px) for panels. Use
thin rules between rows. Restrict blurred artwork to film details and the
featured re-release.

A film's page opens on its backdrop from TMDB: sharp, edge to edge up to 1920px, and
fading into the page (`.fd-scene`). The poster and title start over its lower part. Any
change to the fade must keep text there at 4.5:1 over a pure white or black picture, or
3:1 for the title. Without a backdrop, the page uses the blurred poster and starts higher.

## Shared primitives

Feature stylesheets lay these out but don't restyle them.

| Class | Use |
| --- | --- |
| `.btn` | Outlined button. Add `.btn-p` for the one filled next action, `.btn-g` for a quiet link-like button, `.btn-sm` for row actions and `.btn-icon` for icon-only buttons. Use `aria-disabled` for actions that can't happen yet. |
| `.star` | Star toggle with a stable "Star <title>" label and `aria-pressed`. On artwork, add `.star-over` for a dark disc. It is always visible as an outline. |
| `.seg` | Segmented control. The selected button gets a fill plus a hairline ring. Add `.seg-icon` for icon-only controls. Layout toggles read grid, then list. |
| `.st`, `.st-now`, `.st-sale`, `.st-await`, `.st-track` | Booking status: a dot or ring with text. |
| `.tag-new` | The one "New" tag, on a blue tint. |
| `.open-row`, `.opens` | A row that opens its film wherever you click it. `.open-row` goes on the row and `.opens` on its title button, which stretches over the row and ends in a chevron. Other controls in the row stay on top. |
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
search, last check, a light and dark switch, and settings. At 760px and below use a one-row header
(name, check status, theme, search), expandable search and persistent bottom
navigation. On phones only the filter row stays pinned under the header; the
modes scroll away. On short landscape screens only the header stays sticky. A film
opens in a full-screen dialog with its own Back control and booking bar.

The address holds the page, the Films period or search, any filters and an open film,
for example `#films/upcoming`, `#films/2027-01`, `#films?q=dune`,
`#films/now?sort=popular&cinemas=odeon` and `#favourites/film/<key>`. Favourites keeps its
filter in `show`, and the Cinemas page and a film keep the chosen day in `day`. The IMAX 70mm page is `#imax`, and its menu entry shows only when
IMAX cinemas are configured. Reload, Back and Forward restore the view. Closing
a film goes back. Changing period or filter replaces the entry rather than
adding one.

The main wrapper has a maximum width of 1360px including side gutters of
40px, 24px on tablets and 16px on phones, and never less than the device
safe area. Lists and Favourites rows stop at 880px. At standard density,
use a minimum 178px poster width, 22px between columns and 40px between
rows. Phones keep two columns. Use a 2:3 poster area, a typeset fallback
and a two-line title.

Showing now, Upcoming and Re-releases are the primary modes: one switch,
the current one filled like a primary button. That is the bar's only
solid fill, and there is no underline. A film is in one of them only: anything showing stays in Showing now,
and after that old films go to Re-releases, on sale first, then those still to come. Under Upcoming, a quieter row of months narrows the list, each with the resting fill
Popular has. A month uses the same words as its heading.
Popular is an on/off button beside the layout toggle. It
re-orders the list being browsed by TMDB's daily popularity score, as one list
under one heading; films without a score come last. It never adds a second row
of the same posters. Months, Popular
and `.seg` share one selected look: a fill plus a hairline ring. Search spans
every mode and cinema, so the whole filter bar goes while searching.
Horizontal strips fade at whichever edge has more to scroll.

A poster card says three things under the poster: the title, the scores, and one line for
when you can see it ("Until Thu 7 Jan", "Fri 1 Jan, on sale"). A re-release adds its year
after the title, or its anniversary above it. New, New dates and Booked sit on the poster's
corner. Certificate, running time and cinemas are for the list view and the film's page.

Under a film's title: the critics' mark and score, then Letterboxd's ("77%", "4.2/5").
The critics' mark is a tomato, a gold-sealed tomato when certified fresh, or a green
splat under 60%, so the state never rests on colour alone. Show whichever scores
exist; with none, leave the line out. List view puts them in a column on the right.

Posters load at the size the screen needs. ODEON's comes first; TMDB's replaces one
missing or under 300px wide. With neither, use the cinema's own poster, or its wide
still cropped to 2:3. Showtime serves those itself (`/art/`), so the page loads
pictures only from known hosts.

Don't separate text with middle dots. Facts that read as a phrase use words or a
comma ("12 films, 3 on sale"); separate facts on one line get a wide gap
(`GAP`), as in "1h 40m  Tomorrow". Discord messages follow the same rule.

Showing now lists what leaves soonest first. In the list a showing film gives the
next day you can see it and "Showing until", never its old release date.
When no local title matches a search, TMDB is searched once typing pauses.

## Favourites and booking state

Favourites on Films are one row: as many cards as fit the width, and "See all"
gives the total when some are left out. Phones swipe the row. Films that are showing lead, each with its next two or three times and seat meters, so one
tap opens the cinema's booking page. The full page has booking filters (empty ones
hidden, and none for a single state), a highlight for newly available tickets, a ten-week
timeline once there are two dates to compare, and grouped rows. Use colour, shape and text together.

Starred films with tickets on sale can be marked Booked: with a button beside Starred on the
film page, and a ticket icon beside the star in each Favourites row. Both are toggles with
`aria-pressed`, so pressing again removes the mark. Every change
offers Undo in a toast, like unstarring. Booked adds a `.tag-mark` wherever
the film appears. A starred film whose run here ended a week or more ago
moves out of the strip and the main list into a collapsed Past group, without
a mark. It keeps its star, so a new run brings it back.

| State | Treatment | Evidence |
| --- | --- | --- |
| Showing now | Green dot | Released, with screenings at one of your cinemas |
| Tickets on sale | Blue dot | Upcoming, with screenings at one of your cinemas |
| Awaiting tickets | Neutral hollow ring | In ODEON's catalogue without times |
| Not at your cinemas yet | Neutral dashed ring | A UK date, or a star, before any cinema lists it |

Amber is reserved for scarcity: few seats and last showings. Use an amber
seat meter below 20 seats or from 88% sold. Show the remaining count where
available. Mark sold-out and started performances `aria-disabled`. Never
infer availability from missing seat data. Where a cinema gives a level but no
count, say "Nearly full" rather than a number.

On a bookable film's page, showtimes come first. Day tabs, then one group
per format with its mark shown once. Choosing a time fills the booking bar,
for example "Today 19:15, Laser", and Book is two Tab presses away. The bar
stays in view at every size while the showtimes are on screen. The
synopsis is clamped to three lines with a More toggle. "Dates added from"
appears once above the day tabs.

## Several cinemas

One film is one card, however many cinemas show it. The card's last line says where
in text: one name, two names ("ODEON, Road"), or "ODEON + 2 more". Name only
cinemas selling it. Status and dates cover every chosen cinema.

Logos appear where cinemas are compared: the film page's showtimes, the cinema
filter and the Cinemas page. Never on cards, where they would fight the
posters. Each keeps its own colours on a small tile of its own background, so navy,
black and white marks all read in every theme (`.cin-logo`, with colours and shapes
from `/cinemas.css`). The marks are sized to equal area and the tiles to equal height.
A logo with no colours set takes the text colour and no tile. A badge that doesn't
spell the name has it beside it.

The Cinemas page is a map, the cinemas under it, then the chosen one's films by day.
The same round badge marks a cinema on the map and in the list, so one explains the
other. The map uses the theme's own muted colours (`--m-*` in `places.css`); only the
badges are bright. The wheel scrolls the page and zooms the map only with Ctrl; a
vertical swipe is always the page's. The list does everything the map does, so the
pins stay out of the tab order. Pins that would cover each other move just far enough
apart, and settle on their real spots as you zoom in. Day tabs are the film page's. Today counts only films
still to start.

On the film page each cinema is a row: logo and access icons on the left, times on
the right, stacked on phones. ODEON comes first. The booking bar names the cinema,
"Book at Example". Formats keep their own groups inside a cinema's row.

IMAX 70mm cinemas further away have a section of their own under the showtimes: a day to a
line, four days at first, plain time buttons that open the booking page. Sold-out showings are
counted in one sentence, not drawn. They never appear on cards, the map or the filter.

The IMAX 70mm page lists everything on at those cinemas, one row per film, soonest first: poster
and title on the left, then each cinema's days as on the film page, with "Show N more days" after
the first four and a Website link per cinema. A cinema with nothing on is named at the end.

The cinema filter is one button beside Popular. It applies everywhere and shows
the choice on its face. If a film isn't at the chosen cinemas, its page shows
the others and says so. Alerts follow ODEON only: say so wherever a star is offered
for a film on elsewhere.

Films with only a UK date sit last in their month under "Not at your cinemas yet".
A UK date alone never counts as availability.

## Words and settings

- Cut a sentence before rewriting it. Don't explain what a control already shows, repeat a fact
  that is on screen, or count things nobody needs counted.
- A page has one title and nothing above it. Say when listings were last checked in the header only.
- Settings gives each control one label. An explanation goes in its tooltip.
- Settings reports problems at the top, and nothing when all is well.
- Name things as a visitor would: "Search all films", not "Search TMDB".

## Interaction and maintenance

- Support keyboard navigation, a visible focus ring, Escape and browser Back.
  "/" opens search only when focus isn't in a control.
- Under `pointer: coarse`, keep touch targets at least 44px and account for
  device safe areas.
- Under forced colours, selected states keep a visible border.
- With a password set, anyone not signed in is a guest whose stars live in their browser. Never
  promise a guest an alert, and show the sign-in only in Settings: friends don't need it.
- Respect reduced motion and use short transitions for feedback.
- Only two things move for their own sake, both in `src/ui/motion.js`: a film's poster travels
  between its card and its page, and starring a film pops popcorn. Unstarring and Undo don't.
  Neither runs with reduced motion, and neither delays a click.
- Check long titles, missing images, sparse and crowded timelines, network
  errors, 200% text and both light and dark text contrast.
- Keep venue details in runtime data. Never copy prototype fixtures into
  production.
- Build the shared CSS with `npm run build:css`. The feature styles are in
  `src/ui/favourites.css`, `src/ui/discovery.css`, `src/ui/places.css` and `src/ui/film.css`.
