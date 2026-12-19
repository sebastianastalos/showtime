# Surface brief: watchlist page (`src/ui/`)

- **Scope:** the whole watchlist web page, a replacement visual world for the v0.2.0 dark poster grid
- **Mode:** Operate
- **Audience and job:** the owner alone, on PC or phone. They star a known title fast, or browse what's coming, especially re-releases. See PRODUCT.md.
- **Proof:** the live ODEON catalogue and screening dates, ODEON posters, and TMDB original years for re-releases.
- **Constraints:** DaisyUI v5 and Tailwind v4 compiled at image build; no CDN; strict CSP (`script-src 'self'`); posters from vwc.odeon.co.uk; WCAG AA; light and dark follow the device setting.
- **Open decisions:** none.

## Direction contract

**THESIS:** Upcoming films read as a repertory cinema's listings guide: a dated timeline with a colour per month, where re-releases announce themselves. It refuses the category default of a dark streaming-app poster wall.

**OWN-WORLD:** Crisp paper-white with navy-ink type, or deep ink-navy at night. One self-hosted grotesque (Archivo): condensed heavy numerals for dates and normal width for everything else. Each month owns one flat, saturated guide colour, carried by its full-bleed band and its "Back on the big screen" tags. Bookable is green and failing is amber; nothing else is coloured. Edges are crisp with small radii, and rules do the work shadows usually do.

**STORY:** You open the page and immediately see what you've starred and whether it's bookable. You search a title or scan the months, spot a re-release by its colour tag, star it, and trust Discord will ping you.

**FIRST VIEWPORT:** Phone: a slim top bar (Showtime · cinema name, health dot, settings), then a sticky search field with All/Re-releases, then Starred rows, then the first month band. Desktop: the same top bar, with Starred and status in a sticky 320px left rail and search plus the timeline in a reading-width column on the right.

**FORM:** A listings column, with the date numeral gutter as the signature move. List position: 1 of 3 presented, chosen by the user. Seed: none (unavailable). The direction roll needs the Impeccable launcher, which is not installed; the directions were derived manually and the user picked "Programme guide".

**FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
