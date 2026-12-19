---
name: Showtime
description: A repertory cinema's listings guide for one ODEON, with a colour per month and a star to set the tripwire.
colors:
  paper-white: "oklch(99.2% 0.002 250)"
  paper-shade: "oklch(96.4% 0.005 250)"
  paper-rule: "oklch(90.5% 0.008 250)"
  navy-ink: "oklch(22% 0.03 260)"
  ink-navy: "oklch(26% 0.045 262)"
  night-ink: "#14181c"
  night-shade: "#202830"
  night-rule: "#34404b"
  moonlight: "oklch(95% 0.008 250)"
  bookable-green: "oklch(50% 0.13 152)"
  bookable-green-night: "oklch(74% 0.15 152)"
  failing-amber: "oklch(77% 0.16 75)"
  failing-amber-night: "oklch(80% 0.15 75)"
  error-red: "oklch(54% 0.2 27)"
  error-red-night: "oklch(68% 0.18 27)"
  selection-blue: "oklch(56% 0.19 262)"
  month-january: "oklch(56% 0.19 262)"
  month-february: "oklch(58% 0.2 32)"
  month-march: "oklch(54% 0.126 158)"
  month-april: "oklch(56% 0.12 72)"
  month-may: "oklch(57% 0.17 303)"
  month-june: "oklch(54% 0.092 205)"
  month-july: "oklch(58% 0.19 352)"
  month-august: "oklch(54% 0.14 128)"
  month-september: "oklch(57% 0.15 50)"
  month-october: "oklch(56% 0.15 282)"
  month-november: "oklch(55% 0.108 230)"
  month-december: "oklch(58% 0.19 18)"
typography:
  wordmark:
    fontFamily: "Archivo, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 850
    lineHeight: 1
    letterSpacing: "-0.005em"
    fontVariation: "\"wdth\" 72"
  date-numeral:
    fontFamily: "Archivo, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "1.875rem"
    fontWeight: 800
    lineHeight: 0.9
    letterSpacing: "-0.01em"
    fontFeature: "\"tnum\" 1"
    fontVariation: "\"wdth\" 68"
  band-title:
    fontFamily: "Archivo, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 800
    lineHeight: 1
    letterSpacing: "0.02em"
    fontVariation: "\"wdth\" 72"
  day-label:
    fontFamily: "Archivo, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "0.6875rem"
    fontWeight: 600
    letterSpacing: "0.06em"
    fontVariation: "\"wdth\" 80"
  sheet-title:
    fontFamily: "Archivo, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 700
    lineHeight: 1.25
  rail-title:
    fontFamily: "Archivo, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 700
  film-title:
    fontFamily: "Archivo, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.375
  synopsis:
    fontFamily: "Archivo, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.625
  meta:
    fontFamily: "Archivo, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.25
  re-release-tag:
    fontFamily: "Archivo, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 650
    lineHeight: 1.25
  status-small:
    fontFamily: "Archivo, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.333
    fontFeature: "\"tnum\" 1"
  showtime:
    fontFamily: "Archivo, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.25
    fontFeature: "\"tnum\" 1"
  format-mark:
    fontFamily: "Archivo, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "0.6875rem"
    fontWeight: 750
    lineHeight: 1
    letterSpacing: "0.09em"
rounded:
  selector: "0.25rem"
  sm: "0.25rem"
  field: "0.375rem"
  md: "0.375rem"
  box: "0.5rem"
spacing:
  hairline: "1px"
  row-y: "16px"
  row-gap: "18px"
  page-x: "16px"
  page-x-wide: "24px"
  section: "24px"
  touch: "44px"
  container: "72rem"
components:
  top-bar:
    backgroundColor: "{colors.paper-white}"
    textColor: "{colors.navy-ink}"
    minHeight: "72px"
    padding: "0 16px"
  search-field:
    backgroundColor: "{colors.paper-white}"
    textColor: "{colors.navy-ink}"
    rounded: "{rounded.field}"
    height: "2.5rem"
    padding: "0 12px"
  segment:
    backgroundColor: "{colors.paper-shade}"
    textColor: "{colors.navy-ink}"
    rounded: "{rounded.field}"
    height: "2.5rem"
    padding: "0 16px"
  segment-pressed:
    backgroundColor: "{colors.ink-navy}"
    textColor: "{colors.paper-white}"
  month-band:
    backgroundColor: "{colors.paper-white}"
    borderColor: "{colors.month-december}"
    typography: "{typography.band-title}"
    minHeight: "48px"
  film-row:
    textColor: "{colors.navy-ink}"
    typography: "{typography.film-title}"
    padding: "16px 0"
  poster-thumb:
    backgroundColor: "{colors.paper-shade}"
    rounded: "{rounded.field}"
    width: "96px"
    height: "144px"
  star-toggle:
    textColor: "{colors.navy-ink}"
    rounded: "{rounded.field}"
    size: "{spacing.touch}"
  button-primary:
    backgroundColor: "{colors.ink-navy}"
    textColor: "{colors.paper-white}"
    rounded: "{rounded.field}"
    height: "2.5rem"
    padding: "0 16px"
  button-book:
    backgroundColor: "{colors.bookable-green}"
    textColor: "#ffffff"
    rounded: "{rounded.field}"
    height: "2rem"
    padding: "0 12px"
  sheet:
    backgroundColor: "{colors.paper-white}"
    textColor: "{colors.navy-ink}"
    rounded: "{rounded.box}"
    width: "32rem"
  showtime-chip:
    textColor: "{colors.navy-ink}"
    typography: "{typography.showtime}"
    rounded: "{rounded.field}"
    padding: "6px 10px 8px"
    width: "6.5rem"
  showtime-chip-hover:
    backgroundColor: "{colors.paper-shade}"
  fullness-bar:
    backgroundColor: "{colors.paper-rule}"
    rounded: "9999px"
    height: "3px"
  toast:
    backgroundColor: "{colors.ink-navy}"
    textColor: "{colors.paper-white}"
    rounded: "{rounded.box}"
    typography: "{typography.meta}"
---

# Design System: Showtime

## Overview

**Creative North Star: "The Programme Guide"**

The homepage pairs a compact watchlist with a chronological cinema programme. Each entry carries its own release date so two neighbouring films can be read independently. A large poster helps identify the film, and the star stays within reach beside its title.

By day it is crisp paper-white with navy ink; at night it inverts to charcoal with moonlight type, following the device setting. Colour is rationed. Each month owns one saturated guide colour, carried only by its band and its re-release labels. Green means bookable, amber means checks are failing, and everything else stays ink on paper. Hierarchy comes from Archivo's width and weight axes rather than from size jumps or a second typeface.

The default list prioritises release dates and titles. A compact layout switch beside the month shortcuts offers a poster grid for visual browsing. The browser remembers this preference when local storage is available.

**Key Characteristics:**
- One self-hosted variable grotesque (Archivo), condensed and heavy for dates, bands and the wordmark, normal width for everything else.
- A short uppercase release date above each film title.
- Twelve month guide colours, each used only for its own band and re-release tags.
- Flat surfaces (daisyUI depth 0, no noise) separated by 1px rules.
- Small radii: 4px selectors and posters, 6px fields and buttons, 8px boxes.
- Light and dark themes chosen by the device, never by a toggle.

## Colors

Paper and ink, with one flat guide colour per month and two status colours; nothing else is coloured.

### Primary
- **Ink Navy** (oklch(26% 0.045 262)): daisyUI `primary` and `neutral` in the light theme. Fills the pressed segment, the primary sheet action ("Star and alert me", "Book now"), the skip link and neutral toasts. In the dark theme the primary role flips to Moonlight with Night Ink text.
- **Navy Ink** (oklch(22% 0.03 260)): body text in the light theme (`base-content`), the star glyph, the focus outline, and the month headings.

### Secondary
- **Month guide colours** (`month-january` to `month-december`, all around 54–58% lightness): set per section by `[data-m="1…12"]` and exposed as `--band`, `--on-band` and `--tag`. In light, the rule takes the base value and the label mixes the base colour with 8% black for contrast. In dark, the rule lifts to 66% lightness (`--m-d`) and the tag lifts to 70% (`--m-t`). The hue sequence runs blue, vermilion, green, ochre, violet, teal, magenta, olive, orange, indigo, steel blue, crimson.

### Tertiary
- **Bookable Green** (oklch(50% 0.13 152); night oklch(74% 0.15 152)): the word "Bookable" (semibold) and the Book button only.
- **Failing Amber** (oklch(77% 0.16 75); night oklch(80% 0.15 75)): the health dot on the settings button, the soft warning notice above Starred, and the fullness bar of a showing that is 70–89% full.
- **Error Red** (oklch(54% 0.2 27); night oklch(68% 0.18 27)): error toasts, the "Problem" row in settings, and the fullness bar of a showing that is 90% full or more.
- **Selection Blue** (oklch(56% 0.19 262)): daisyUI `accent`, used only for text selection at 28% mix. It is not an interface colour.
- **Official marks:** BBFC rating symbols keep their own regulator colours, like posters keep theirs, because a recoloured rating would misinform. Review-source logos in the details sheet (IMDb yellow, Rotten Tomatoes red, Letterboxd's three dots) keep theirs too, since the logo is how a score is recognised. Cinema format logos never do: Dolby and IMAX are drawn in the ink colour.

### Neutral
- **Paper White** (oklch(99.2% 0.002 250)): the page and sheets in light (`base-100`).
- **Paper Shade** (oklch(96.4% 0.005 250)): Starred backgrounds, unpressed segments, poster placeholders and the settings status panel (`base-200`).
- **Paper Rule** (oklch(90.5% 0.008 250)): every 1px rule, the header border and the scrollbar thumb (`base-300`).
- **Night Ink** (#14181c), **Night Shade** (#202830), **Night Rule** (#34404b) and **Moonlight** (oklch(95% 0.008 250)): the same four roles in the dark theme.
- Secondary text is Navy Ink or Moonlight at reduced opacity: 85% for the synopsis, 70% for metadata, the cinema name and weekday labels, and 60% for counts and the check time.

### Named Rules
**The One Colour a Month Rule.** A month's guide colour appears only on that month's band and on the re-release tags of films opening in that month; it never becomes a button, link, focus ring or background elsewhere.

**The Status Colour Rule.** Green is reserved for "Bookable" and the Book button, and amber for failing checks; a coloured word anywhere else is a defect. The one exception is the fullness bar on a showtime: an ink bar below 70% full, amber from 70% and red from 90%. Only the 3px bar takes the colour, never text; once it turns amber or red, the seats left are spelled out in ink beside it.

**The Ink Star Rule.** The star is drawn in the text colour, an outline when off and filled when on, so starring never competes with the month colours.

## Typography

**Display, Body and Label Font:** Archivo (variable, weight 100–900, width 62–125%), self-hosted as `fonts/archivo-latin.woff2` and preloaded, falling back to `ui-sans-serif, system-ui, "Segoe UI", sans-serif`. Font synthesis is off. One family does everything: narrowing the width axis to 68–80% with weights of 800–850 gives the listings-guide display voice, while normal width at 400–700 carries the reading text.

### Hierarchy
- **Wordmark** (850, 1.875rem, line-height 1, width 72%, −0.005em): "Showtime" in the top bar only.
- **Release date** (650, 0.75rem, uppercase) above each title.
- **Band title** (800, 1.5rem, line-height 1, width 72%, uppercase, +0.02em): the month name, with the year added only when it is not the current year, and "Showing now".
- **Date labels** use the short weekday, day and month, or Today.
- **Sheet title** (700, 1.25rem, line-height 1.25, balanced): the film title in the details sheet. Settings uses 700 at 1.125rem.
- **Starred heading** (800, 1.25rem, condensed).
- **Film title** (600, 1.125rem on desktop and 1rem on phones).
- **Synopsis** (400, 0.9375rem, line-height 1.625, 85% opacity, pretty wrapping): the details sheet only.
- **Meta** (400, 0.875rem): the BBFC symbol (16px in rows, 20px in the sheet; the rating as text when there is no symbol), then runtime · status · "New dates", at 70% opacity, joined by middle dots. "New dates" is semibold at full ink.
- **Showtime** (600, 0.9375rem, tabular): the start time, followed by the finish time (400, 0.6875rem, 60%) as "–19:56".
- **Format mark** (ink): the Dolby logo 11px high and the IMAX logo 9px high, from vector sprites; iSense at 750, 0.75rem, width 88%, as ODEON writes it; Laser and Infinity Vision at 750, 0.6875rem, width 88%, uppercase, +0.09em; "Standard" at 400, 0.75rem.
- **Re-release tag** (650, 0.875rem, month tag colour): "Re-release · 1990".
- **Status small** (400, 0.75rem, tabular, 60% opacity): "Checked 15:43 · next 16:13" beside Starred.

### Named Rules
**The Width Not Size Rule.** Display hierarchy comes from Archivo's width and weight axes; the largest type on the page is the 1.875rem wordmark, and no heading exceeds it.

**The Tabular Figures Rule.** Counts, times and date numerals use tabular figures so columns of numbers hold still as data refreshes.

## Layout

Content is centred within 72rem with 16px side padding, increasing to 24px at 640px. The sticky masthead contains the cinema, search, filters and settings. Search and filters wrap onto their own row below 832px and stack below 360px.

Starred sits above the programme. Search and the Re-releases filter hide it while active. A horizontal row of month shortcuts appears when results span several months. Month headings stick below the masthead using its measured height.

At 768px and above, Starred and the default programme list use two columns. Films read left to right, then down, with 32px between columns. Smaller screens use one column.

## Elevation & Depth

Flat by design: daisyUI `--depth` and `--noise` are both 0, and surfaces are told apart by tone (Paper White against Paper Shade) and 1px rules, never by lift. Only layers that genuinely float above the page cast a shadow.

**Shadow Vocabulary:**
- **Poster hairline** (`inset 0 0 0 1px` of the text colour at 10%): keeps pale posters and empty placeholders from dissolving into the page. It is an edge, not a lift.
- **Poster lift** (`0 6px 14px -6px oklch(0% 0 0 / .45)` with a 1px rise and 1.05 scale over 240ms, pointer devices only): the thumbnail of the film row under the pointer. The poster lifts; the row itself never does.
- **Sheet** (`0 25px 50px -12px oklch(0% 0 0 / .25)`, daisyUI's modal default) over a backdrop of `oklch(0% 0 0 / .4)`.
- **Toast** (Tailwind `shadow-lg`: `0 10px 15px -3px rgb(0 0 0 / .1), 0 4px 6px -4px rgb(0 0 0 / .1)`).

### Named Rules
**The Rules Not Shadows Rule.** Rows, bands, Starred and the search row never take a shadow; if two things need separating, use a 1px Paper Rule or a step of tone.

## Shapes

Crisp edges with small radii taken from three daisyUI tokens: 4px for selectors (`--radius-selector`), 6px for fields and buttons (`--radius-field`), and 8px for boxes, sheets, row hovers and toasts (`--radius-box`). Programme and details posters use 6px. The bottom sheet rounds only its top corners. The round forms are the 8px health dot, the 5px "New" dot and the fully rounded 3px fullness bar. The empty Starred state uses a dashed 1px Paper Rule border. Borders everywhere are 1px (`--border: 1px`).

## Components

### Top bar
The sticky masthead includes search, filters, the condensed wordmark, the cinema name at 70% (truncating), and a ghost square settings button carrying a Lucide sliders icon. When checks fail, a Failing Amber status dot sits on the button's corner and its label becomes "Settings (checks are failing)".

### Search field and segmented filter
*Two ways in, side by side.* A daisyUI `input` (40px, 6px radius, 1px border) with a search icon at 60% opacity, a ghost clear button once there is text, and a `/` keyboard hint from 1024px. "/" focuses search from anywhere outside a field or sheet, and Escape clears it. Beside it, the All / Re-releases segment is a daisyUI `join` of two buttons: unpressed segments are Paper Shade with ink text, and the pressed one (`aria-pressed="true"`) fills with the theme's primary: Ink Navy with Paper White text by day, Moonlight with Night Ink text at night. The segment hides itself when re-release detection is off and no re-releases exist.

### Month heading
The month and count sit above a 2px rule in the month colour. Showing now has a neutral rule and a chevron. It starts collapsed and opens under the Re-releases filter.

### Poster grid
Each film uses a 2∶3 poster with an independent star at the top right. The date, title and metadata sit below it. The grid fits two columns on phones and up to six on desktop. Switching layouts preserves the current filters and search.

### Film row
A poster (96×144px, or 80×120px on phones) sits beside the date, title, certificate, runtime and availability. Re-releases carry a coloured label and original year when known. The film button opens details and the independent star toggles alerts.

### Star toggle
*An ink star, 44px to hit.* A ghost square daisyUI button (44×44px) with a 20px Lucide star. Off is an outline, on is filled with the current colour, and a press scales the glyph to 0.86 (160ms, `cubic-bezier(0.16, 1, 0.3, 1)`). When on, the button's background stays transparent until hovered. Its label reads "Star …" or "Unstar …" with the film's title. Starring is optimistic, rolls back with an error toast if the save fails, and every star for the same film stays in sync.

### Starred
Show two films by default, bookable first and then by release date. Show all expands the list in place. Each entry includes the title, status, poster and star, plus a Book link when tickets are available. The last check time appears beside the heading.

### Details sheet
*Everything needed to decide, nothing more.* A daisyUI modal that rises from the bottom on a phone and centres from 640px (max 32rem wide, 88dvh tall). The header pairs a 100×150px poster (6px radius) with the title, meta, status line and re-release tag, plus a ghost close button. Then the full synopsis, the review scores (below), the Trailer link and (for films not yet bookable) the ODEON page link, with Lucide play and arrow icons. A bookable film then shows its times (below). The footer is separated by a 1px rule, sticks to the bottom of the sheet and respects the safe-area inset. Footer actions: "Star and alert me" (primary) for an unstarred upcoming film; once starred, the status text "★ Starred · Discord will ping you" with a ghost "Unstar" button; "Book now" (Bookable Green) plus a ghost Star toggle when bookable. Clicking the backdrop closes it.

### Review scores
*Recognised at a glance, the way a player app shows them.* A row under the synopsis, 16px above the links: each source's logo at 18px (Letterboxd's dots 11px high) followed by its score in 600, 0.9375rem, tabular, in the order IMDb (7.7), Rotten Tomatoes critics (66%), Rotten Tomatoes audience (84%, a popcorn bucket) and Letterboxd (3.6), 20px apart. Only sources with a score appear, and with none the row disappears, which is usual for films not yet released. Three skeleton blocks hold its place while it loads, then it rises in. Each item is named in full for screen readers ("IMDb 7.7 out of 10") and as a tooltip. Scores come from MDBList and show only when `MDBLIST_API_KEY` is set.

### Times
*A cinema's own listing board, one day at a time.* A "Times" heading with a 60% hint. Beneath it, what every showing of the film offers is said once, as a 0.75rem line at 70%: "Every showing:" then 14px Lucide icons with words (Recliners, Wheelchair access, Audio description, Subtitles, Flashing images). When the film plays in more than one format, a row of extra-small segmented buttons follows: "All formats" and each format's mark, best first (Dolby Cinema, IMAX, iSense, Infinity Vision, Laser, Standard).

Each day opens with its day label in ink followed by a 1px Paper Rule running to the edge; newly added days add "● New" (a 5px ink dot and the word). Within a day, showings are grouped by format, and by 3D, Kids or Relaxed, under the format mark, which sits above its times on a phone and in a 5.75rem column beside them from 640px. The first three days show, with a ghost "Show N more days" button.

Times sit in a grid of equal chips (at least 6.5rem, 6px gaps), each a 6px-radius box with a 1px rule: the start and finish time on the first line, and a 3px fullness bar on the second (see the Status Colour Rule) with "N left" beside it once it turns amber or red. The bar grows from empty over 700ms the first time its data arrives, in batches of twelve in page order, and holds still on later refreshes. A feature only some showings have appears as a 14px icon at 60% after the bar, with its name as a tooltip. Each chip links to that screening's seat picker on odeon.co.uk; on hover its border turns ink and it fills with Paper Shade. A sold-out showing isn't a link: its time is struck through, it reads "Sold out", and it dims to 50%. Each chip's label spells out the time, the finish, the format, the features, the day, how full it is and the seats left. While loading, skeleton blocks echo a day label, a format mark and three chips; the times then rise in over 260ms.

### Settings sheet
*Two switches and a health report.* The same modal, max 28rem wide: the title with a close button, then rows divided by 1px rules, each pairing a semibold label and a 70% explanation with a daisyUI `toggle` (or a small "Send test" button, which shows a spinner while sending). Beneath, a two-column definition list on Paper Shade (8px radius, 16px padding) reports the last check, the next check, re-release detection and any problem (in Error Red).

### Toasts
*A quiet confirmation, never a celebration.* A manual popover, so toasts appear above an open sheet, anchored bottom-centre on a phone and bottom-right from 640px. The neutral tone is Ink Navy with Paper White text (Night Rule with Moonlight text at night), and the error tone is daisyUI's error alert. 0.875rem text with at most two on screen; they fade out over 200ms after 3–6 seconds. The "already bookable" toast carries a "Book now" link.

### Notices and loading
A soft warning alert above Starred explains failing checks or an unreachable server, with a "Details" link that opens settings. While loading, skeleton blocks echo the band and rows, and the listings rise in over 260ms (4px, `cubic-bezier(0.16, 1, 0.3, 1)`) when they arrive; while the first check runs, a small spinner and two lines of text explain that the page fills itself in.

## Do's and Don'ts

### Do:
- **Do** give each month exactly one guide colour through `[data-m]`, and use its `--band` only for the month band and its `--tag` only for re-release labels.
- **Do** include a release date on every film in the programme.
- **Do** separate rows, dates and sections with 1px Paper Rule (oklch(90.5% 0.008 250)) or Night Rule (#34404b) lines and steps of tone.
- **Do** keep star toggles and other phone controls at 44px or larger.
- **Do** keep text under 18px at 60% opacity or more of the ink colour (4.53:1 on Paper White); use 70% for metadata.
- **Do** follow the device's light or dark setting through `prefers-color-scheme`, with `guide-light` as the default theme and `guide-dark` as the dark one.
- **Do** use Lucide stroke icons (stroke width 2) from the inline sprite, at 16–20px, or 14px for showing features.
- **Do** honour reduced motion: every transition and animation collapses to 0.01ms.

### Don't:
- **Don't** build a dark streaming-app poster wall: posters stay thumbnails beside titles, never a grid of artwork.
- **Don't** use a month colour for buttons, links, focus rings, the "Showing now" band or any surface outside its own month.
- **Don't** colour the star yellow or gold; it is always drawn in the ink colour.
- **Don't** add shadows to rows, bands, Starred or the search row; shadows belong only to sheets, toasts and the hovered poster's lift.
- **Don't** add a second typeface or a system display face; Archivo's width and weight axes carry the hierarchy.
- **Don't** use radii larger than 8px (`--radius-box`) except on the status dot, the "New" dot and the fullness bar.
- **Don't** use ODEON or any other cinema chain's branding or lookalike styling.
- **Don't** add review scores, cast lists or other decoration to film rows; title, meta (with the BBFC symbol), status and the re-release tag are the whole row.
- **Don't** recolour format logos or redraw ODEON's own formats as lookalike logos; they are ink marks or plain type.
