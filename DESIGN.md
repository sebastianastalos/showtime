---
name: Showtime
description: A repertory cinema's listings guide for one ODEON, with a colour per month and a star to set the tripwire.
colors:
  paper-white: "oklch(99.2% 0.002 250)"
  paper-shade: "oklch(96.4% 0.005 250)"
  paper-rule: "oklch(90.5% 0.008 250)"
  navy-ink: "oklch(22% 0.03 260)"
  ink-navy: "oklch(26% 0.045 262)"
  night-ink: "oklch(17% 0.025 262)"
  night-shade: "oklch(20.5% 0.028 262)"
  night-rule: "oklch(29% 0.03 262)"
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
  row-y: "8px"
  row-gap: "12px"
  page-x: "16px"
  page-x-wide: "24px"
  section: "24px"
  rail-gap: "56px"
  date-gutter: "3rem"
  date-gutter-wide: "3.5rem"
  rail-width: "320px"
  top-bar: "56px"
  touch: "44px"
  container: "72rem"
components:
  top-bar:
    backgroundColor: "{colors.paper-white}"
    textColor: "{colors.navy-ink}"
    height: "{spacing.top-bar}"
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
    backgroundColor: "{colors.month-december}"
    textColor: "#ffffff"
    typography: "{typography.band-title}"
    padding: "8px 16px"
  month-band-desktop:
    rounded: "{rounded.sm}"
    padding: "8px 12px"
  showing-now-band:
    backgroundColor: "{colors.paper-shade}"
    textColor: "{colors.navy-ink}"
    typography: "{typography.band-title}"
    padding: "8px 16px"
  date-gutter:
    textColor: "{colors.navy-ink}"
    typography: "{typography.date-numeral}"
    width: "{spacing.date-gutter}"
    padding: "12px 0 0"
  film-row:
    textColor: "{colors.navy-ink}"
    typography: "{typography.film-title}"
    rounded: "{rounded.box}"
    padding: "8px 6px"
  film-row-hover:
    backgroundColor: "{colors.paper-shade}"
  poster-thumb:
    backgroundColor: "{colors.paper-shade}"
    rounded: "{rounded.sm}"
    width: "40px"
    height: "60px"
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

Upcoming films read as a repertory cinema's printed listings: a dated timeline, a flat colour per month, and re-releases that announce themselves. The page is a planning surface for one person who either knows the title already or wants to scan what is coming, so the world is built from the furniture of a listings guide rather than a storefront: a narrow date gutter of condensed heavy numerals, full-bleed month bands, hairline rules between entries and small poster thumbnails that support the title instead of replacing it.

By day it is crisp paper-white with navy ink; at night it inverts to deep ink-navy with moonlight type, following the device setting. Colour is rationed. Each month owns one saturated guide colour, carried only by its band and its "Back on the big screen" tags. Green means bookable, amber means checks are failing, and everything else stays ink on paper. Hierarchy comes from Archivo's width and weight axes rather than from size jumps or a second typeface.

It rejects the category default of a dark streaming-app poster wall: no grid of posters, no glossy cards, no ambient glow. Rules do the work shadows usually do.

**Key Characteristics:**
- One self-hosted variable grotesque (Archivo), condensed and heavy for dates, bands and the wordmark, normal width for everything else.
- A date gutter of condensed numerals as the signature move.
- Twelve month guide colours, each used only for its own band and re-release tags.
- Flat surfaces (daisyUI depth 0, no noise) separated by 1px rules.
- Small radii: 4px selectors and posters, 6px fields and buttons, 8px boxes.
- Light and dark themes chosen by the device, never by a toggle.

## Colors

Paper and ink, with one flat guide colour per month and two status colours; nothing else is coloured.

### Primary
- **Ink Navy** (oklch(26% 0.045 262)): daisyUI `primary` and `neutral` in the light theme. Fills the pressed segment, the primary sheet action ("Star and alert me", "Book now"), the skip link and neutral toasts. In the dark theme the primary role flips to Moonlight with Night Ink text.
- **Navy Ink** (oklch(22% 0.03 260)): body text in the light theme (`base-content`), the star glyph, the focus outline, and the text on dark-theme month bands.

### Secondary
- **Month guide colours** (`month-january` to `month-december`, all around 54–58% lightness): set per section by `[data-m="1…12"]` and exposed as `--band`, `--on-band` and `--tag`. In light, the band takes the base value with white text (about 4.7–4.9:1) and the tag uses the same value on paper (about 4.6–4.8:1). In dark, the band lifts to 66% lightness with Navy Ink text (`--m-d`) and the tag lifts to 70% (`--m-t`). The hue sequence runs blue, vermilion, green, ochre, violet, teal, magenta, olive, orange, indigo, steel blue, crimson.

### Tertiary
- **Bookable Green** (oklch(50% 0.13 152); night oklch(74% 0.15 152)): the word "Bookable" (semibold) and the Book button only.
- **Failing Amber** (oklch(77% 0.16 75); night oklch(80% 0.15 75)): the health dot on the settings button, the soft warning notice above Starred, and the fullness bar of a showing that is 70–89% full.
- **Error Red** (oklch(54% 0.2 27); night oklch(68% 0.18 27)): error toasts, the "Problem" row in settings, and the fullness bar of a showing that is 90% full or more.
- **Selection Blue** (oklch(56% 0.19 262)): daisyUI `accent`, used only for text selection at 28% mix. It is not an interface colour.
- **Official marks:** BBFC rating symbols keep their own regulator colours, like posters keep theirs, because a recoloured rating would misinform. Review-source logos in the details sheet (IMDb yellow, Rotten Tomatoes red, Letterboxd's three dots) keep theirs too, since the logo is how a score is recognised. Cinema format logos never do: Dolby and IMAX are drawn in the ink colour.

### Neutral
- **Paper White** (oklch(99.2% 0.002 250)): the page and sheets in light (`base-100`).
- **Paper Shade** (oklch(96.4% 0.005 250)): row hover, the "Showing now" band, unpressed segments, poster placeholders and the settings status panel (`base-200`).
- **Paper Rule** (oklch(90.5% 0.008 250)): every 1px rule, the header border and the scrollbar thumb (`base-300`).
- **Night Ink** (oklch(17% 0.025 262)), **Night Shade** (oklch(20.5% 0.028 262)), **Night Rule** (oklch(29% 0.03 262)) and **Moonlight** (oklch(95% 0.008 250)): the same four roles in the dark theme.
- Secondary text is Navy Ink or Moonlight at reduced opacity: 85% for the synopsis, 70% for metadata, the cinema name and weekday labels, and 60% for counts and the check time.

### Named Rules
**The One Colour a Month Rule.** A month's guide colour appears only on that month's band and on the re-release tags of films opening in that month; it never becomes a button, link, focus ring or background elsewhere.

**The Status Colour Rule.** Green is reserved for "Bookable" and the Book button, and amber for failing checks; a coloured word anywhere else is a defect. The one exception is the fullness bar on a showtime: an ink bar below 70% full, amber from 70% and red from 90%. Only the 3px bar takes the colour, never text; once it turns amber or red, the seats left are spelled out in ink beside it.

**The Ink Star Rule.** The star is drawn in the text colour, an outline when off and filled when on, so starring never competes with the month colours.

## Typography

**Display, Body and Label Font:** Archivo (variable, weight 100–900, width 62–125%), self-hosted as `fonts/archivo-latin.woff2` and preloaded, falling back to `ui-sans-serif, system-ui, "Segoe UI", sans-serif`. Font synthesis is off. One family does everything: narrowing the width axis to 68–80% with weights of 800–850 gives the listings-guide display voice, while normal width at 400–700 carries the reading text.

### Hierarchy
- **Wordmark** (850, 1.5rem, line-height 1, width 72%, −0.005em): "Showtime" in the top bar only.
- **Date numeral** (800, 1.875rem, line-height 0.9, width 68%, tabular, −0.01em): the day of the month in the gutter. This is the signature.
- **Band title** (800, 1.125rem, line-height 1, width 72%, uppercase, +0.02em): the month name, with the year added only when it is not the current year, and "Showing now".
- **Day label** (600, 0.6875rem, width 80%, uppercase, +0.06em): the weekday ("Today" for today) under each numeral, or the short month name under past and searched dates.
- **Sheet title** (700, 1.25rem, line-height 1.25, balanced): the film title in the details sheet. Settings uses 700 at 1.125rem.
- **Rail title** (700, 0.9375rem): "Starred".
- **Film title** (600, 1rem, line-height 1.375, clamped to two lines): every film row and starred item.
- **Synopsis** (400, 0.9375rem, line-height 1.625, 85% opacity, pretty wrapping): the details sheet only.
- **Meta** (400, 0.875rem): the BBFC symbol (16px in rows, 20px in the sheet; the rating as text when there is no symbol), then runtime · status · "New dates", at 70% opacity, joined by middle dots. "New dates" is semibold at full ink.
- **Showtime** (600, 0.9375rem, tabular): the start time, followed by the finish time (400, 0.6875rem, 60%) as "–19:56".
- **Format mark** (ink): the Dolby logo 11px high and the IMAX logo 9px high, from vector sprites; iSense at 750, 0.75rem, width 88%, as ODEON writes it; Laser and Infinity Vision at 750, 0.6875rem, width 88%, uppercase, +0.09em; "Standard" at 400, 0.75rem.
- **Re-release tag** (650, 0.875rem, month tag colour): "Back on the big screen · 1990".
- **Status small** (400, 0.75rem, tabular, 60% opacity): "Checked 15:43 · next 16:13" in the desktop rail.

### Named Rules
**The Width Not Size Rule.** Display hierarchy comes from Archivo's width and weight axes; the largest type on the page is the 1.875rem date numeral, and no heading exceeds it.

**The Tabular Figures Rule.** Counts, times and date numerals use tabular figures so columns of numbers hold still as data refreshes.

## Layout

A single listings column on a phone and a two-column guide from 1024px. Content sits in a centred container (max 72rem) with 16px side padding, rising to 24px from 640px. The top bar is 56px high with a 1px rule beneath it.

- **Phone (below 1024px):** top bar, then a sticky search row (search field plus the All / Re-releases segment, 12px vertical padding), then Starred, then the timeline. Month bands bleed to the screen edges (negative 16/24px margins) and stick directly beneath the search row via `--sticky-top`, which a ResizeObserver keeps equal to the search row's height. While a search is active the Starred rail is hidden so results lead.
- **Desktop (1024px and up):** a grid of a 320px rail and a flexible timeline column with a 56px gap. The rail is sticky, as tall as the viewport, and scrolls on its own. The search row sits over the timeline column only, and bands stop bleeding and take a 4px radius.
- **Date gutter:** each release date is a grid row of a 3rem gutter (3.5rem from 640px) and the films opening that day. The gutter's numeral sits 12px from the row top.
- **Rhythm:** film rows have 8px vertical padding and a 12px gap between poster and text; starred items have 6px. Sections are 24px apart. The listings end with 112px of padding so the last row clears the toast area.
- **Breakpoints:** 640px (`sm`) widens gutters and padding and centres sheets; 1024px (`lg`) brings in the rail.

## Elevation & Depth

Flat by design: daisyUI `--depth` and `--noise` are both 0, and surfaces are told apart by tone (Paper White against Paper Shade) and 1px rules, never by lift. Only layers that genuinely float above the page cast a shadow.

**Shadow Vocabulary:**
- **Poster hairline** (`inset 0 0 0 1px` of the text colour at 10%): keeps pale posters and empty placeholders from dissolving into the page. It is an edge, not a lift.
- **Poster lift** (`0 6px 14px -6px oklch(0% 0 0 / .45)` with a 1px rise and 1.05 scale over 240ms, pointer devices only): the thumbnail of the film row under the pointer. The poster lifts; the row itself never does.
- **Sheet** (`0 25px 50px -12px oklch(0% 0 0 / .25)`, daisyUI's modal default) over a backdrop of `oklch(0% 0 0 / .4)`.
- **Toast** (Tailwind `shadow-lg`: `0 10px 15px -3px rgb(0 0 0 / .1), 0 4px 6px -4px rgb(0 0 0 / .1)`).

### Named Rules
**The Rules Not Shadows Rule.** Rows, bands, the rail and the search row never take a shadow; if two things need separating, use a 1px Paper Rule or a step of tone.

## Shapes

Crisp edges with small radii taken from three daisyUI tokens: 4px for selectors (`--radius-selector`), 6px for fields and buttons (`--radius-field`), and 8px for boxes, sheets, row hovers and toasts (`--radius-box`). Thumbnails and desktop bands use 4px, and the details-sheet poster 6px. On a phone, bands are full-bleed and square. The bottom sheet rounds only its top corners. The round forms are the 8px health dot, the 5px "New" dot and the fully rounded 3px fullness bar. The empty Starred state uses a dashed 1px Paper Rule border. Borders everywhere are 1px (`--border: 1px`).

## Components

### Top bar
*A slim masthead, not a navigation bar.* 56px high, with a 1px rule beneath. Left to right: the condensed wordmark, the cinema name at 70% (truncating), and a ghost square settings button carrying a Lucide sliders icon. When checks fail, a Failing Amber status dot sits on the button's corner and its label becomes "Settings (checks are failing)".

### Search field and segmented filter
*Two ways in, side by side.* A daisyUI `input` (40px, 6px radius, 1px border) with a search icon at 60% opacity, a ghost clear button once there is text, and a `/` keyboard hint from 1024px. "/" focuses search from anywhere outside a field or sheet, and Escape clears it. Beside it, the All / Re-releases segment is a daisyUI `join` of two buttons: unpressed segments are Paper Shade with ink text, and the pressed one (`aria-pressed="true"`) fills with the theme's primary: Ink Navy with Paper White text by day, Moonlight with Night Ink text at night. The segment hides itself when re-release detection is off and no re-releases exist.

### Month band (signature)
*The colour of the month, edge to edge.* A sticky heading (`.guide-band`) in the month's `--band` colour with `--on-band` text: the band title on the left and "16 films" (0.875rem, semibold, tabular) on the right, padded 8px by 16px (24px from 640px, 12px with a 4px radius from 1024px). It stacks under the search row while its month scrolls by. The "Showing now" band shares the shape but is Paper Shade with ink text, works as a disclosure (rotating chevron, 200ms), starts collapsed, and opens itself under the Re-releases filter.

### Date gutter (signature)
*The numeral comes first.* A 3rem column (3.5rem from 640px) holding the condensed date numeral and a day label at 70% beneath it. Each date row ends with a 1px rule, and films within a date are divided by 1px rules too. Past dates dim the whole gutter to 60%.

### Film row
*Title first, poster as support.* A full-width button (rounded 8px, 8px by 6px padding, hover fills Paper Shade over 150ms and lifts the poster) holding a 40×60px poster thumbnail (4px radius, hairline, fading in over 280ms if it wasn't cached) and a text stack: the film title (two lines at most), the meta line with "Bookable" in semibold green when relevant and "New dates" when ODEON added screening dates in the last 48 hours, and the re-release tag on its own line. The star toggle sits to the right outside the button. Clicking the row opens the details sheet, and focus returns to the row when the sheet closes.

### Star toggle
*An ink star, 44px to hit.* A ghost square daisyUI button (44×44px) with a 20px Lucide star. Off is an outline, on is filled with the current colour, and a press scales the glyph to 0.86 (160ms, `cubic-bezier(0.16, 1, 0.3, 1)`). When on, the button's background stays transparent until hovered. Its label reads "Star …" or "Unstar …" with the film's title. Starring is optimistic, rolls back with an error toast if the save fails, and every star for the same film stays in sync.

### Starred rail
*What you are waiting for, bookable first.* A heading row ("Starred" with its count at 60% beside it, and "Checked 15:43" at 60% on the right below 1024px) over a list of items: a 36×54px thumbnail, the title, and a status line ("Bookable" in green with an optional "· from Fri 9 Jan" and "· New dates", or "Waiting · opens Fri 1 Jan"). Bookable items gain a small green Book button (32px high) that opens the ODEON page. Items are sorted bookable first, then by release date. When empty, a dashed box explains that Discord will ping you. On desktop the check time sits beneath at 0.75rem and 60%.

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
- **Do** give each month exactly one guide colour through `[data-m]`, and use its `--band` only for the month band and its `--tag` only for "Back on the big screen" tags.
- **Do** set every date in the condensed numeral (Archivo 800, width 68%, 1.875rem, tabular) in a 3rem gutter, widening to 3.5rem from 640px.
- **Do** separate rows, dates and sections with 1px Paper Rule (oklch(90.5% 0.008 250)) or Night Rule (oklch(29% 0.03 262)) lines and steps of tone.
- **Do** keep star toggles and other phone controls at 44px or larger.
- **Do** keep text under 18px at 60% opacity or more of the ink colour (4.53:1 on Paper White); use 70% for metadata.
- **Do** follow the device's light or dark setting through `prefers-color-scheme`, with `guide-light` as the default theme and `guide-dark` as the dark one.
- **Do** use Lucide stroke icons (stroke width 2) from the inline sprite, at 16–20px, or 14px for showing features.
- **Do** honour reduced motion: every transition and animation collapses to 0.01ms.

### Don't:
- **Don't** build a dark streaming-app poster wall: posters stay thumbnails beside titles, never a grid of artwork.
- **Don't** use a month colour for buttons, links, focus rings, the "Showing now" band or any surface outside its own month.
- **Don't** colour the star yellow or gold; it is always drawn in the ink colour.
- **Don't** add shadows to rows, bands, the rail or the search row; shadows belong only to sheets, toasts and the hovered poster's lift.
- **Don't** add a second typeface or a system display face; Archivo's width and weight axes carry the hierarchy.
- **Don't** use radii larger than 8px (`--radius-box`) except on the status dot, the "New" dot and the fullness bar.
- **Don't** use ODEON or any other cinema chain's branding or lookalike styling.
- **Don't** add review scores, cast lists or other decoration to film rows; title, meta (with the BBFC symbol), status and the re-release tag are the whole row.
- **Don't** recolour format logos or redraw ODEON's own formats as lookalike logos; they are ink marks or plain type.
