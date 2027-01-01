# Showtime

Posts to Discord when a starred film becomes bookable at your ODEON cinema.
Local setup, env var names, tests, versioning and the NAS deploy note are in [AGENTS.md](AGENTS.md).
It runs as a small container on a home server and checks every 5 minutes, or every
minute when ODEON usually releases next week's times.

## How it works

It uses the Vista API behind odeon.co.uk. The approach is borrowed from
[andycroll/odeon_uk](https://github.com/andycroll/odeon_uk):

1. It reads the site's public guest token from `odeon.co.uk/my-account/`, and reuses
   it until it nearly expires (about 12 hours).
2. Every check, `film-screening-dates?siteIds=…` returns every film with screenings at
   the cinema. This is the only request most checks make.
3. Every 30 minutes, or sooner when a film it doesn't know gets screenings, `films`
   refreshes titles, release dates and runtimes.

Opening a bookable film on the page fetches its times from
`showtimes/by-business-date/…`, ordered by start time for the selected day and filterable by format (Dolby Cinema, IMAX, iSense,
Infinity Vision, Laser or standard) with each showing's finish time and features such
as recliners, subtitles or audio description. A bar under each time shows how full it
is, from `showtimes/{id}/seat-availability`: one request per showing on screen,
cached for five minutes on the server and two minutes in the browser. Selecting a
time links to that screening's seat or ticket picker on odeon.co.uk. If the seat
map reports no seats left, the page marks the screening sold out and clears any
selection for it. Screening dates ODEON added in the last 48 hours are marked as new.

Films it has already seen are kept in `state.json`. The first check for a cinema
records what is already listed and only alerts for starred films. It posts one
confirmation naming upcoming releases already bookable. After that, a starred film gets
one alert the first time it has screenings there. Other films alert only if **Alert me
about every new film** is turned on in Settings; it is off by default. On Discord the alert shows the poster,
rating and runtime, and the showtimes for the first three days, grouped by format,
with each time linking to ODEON's seat picker.

ODEON publishes each film week (Friday to Thursday) on Tuesday at around 5pm, or on
Wednesday in a week with a bank holiday. Showtime checks every minute on Tuesday and
Wednesday afternoons, so it sees a release within a minute or so. When many films
get dates in the same week at once, it posts one "Times for … are out" message that
names the starred films showing that week, and notes when only starred films get
their own alerts. Starred films showing now that the release leaves out are in their
final week: one "⏳ Final week for …" message names them, with each film's last
showing and a link to its ODEON page. Each film gets it once per run, and never if
it is marked Booked. It is only sent for a release that also gets the weekly
message, never for an early batch. Every film and screening date is logged
as it first appears in `releases.jsonl` beside `state.json`, so the real pattern for
your cinema can be checked later. The `ignore` regexes in
[config.json](config.json) skip opera, ballet and theatre broadcasts.

Showtime saves pending film alerts and weekly announcements in `state.json`.
It retries failed messages on the next check, even after a restart, until the
last listed date or the end of the film week. Each successful webhook batch is
recorded separately. A duplicate is still possible if the webhook accepts a
message but Showtime loses the response or stops before saving the result.

### Watchlist

In `--loop` mode the web app runs on port 8080. **Films** is a cinema
listings guide: upcoming films from ODEON's catalogue, grouped by month and
opening date, with posters. Old films coming back have their own **Re-releases** list. **Popular** puts the films people are looking up most
first, in Showing now, Upcoming, Re-releases or any month (it needs `TMDB_API_KEY`, and the
scores are read once a day). A film's page opens on its backdrop, also from TMDB. Star the ones you care about. A starred film gets its
own ⭐ Discord message when it first gets screenings. Starring a film that is
already bookable offers a Book now link instead. Settings on the page turn on
alerts for every other new film too, show opera and theatre events, hide
Indian-language films (which needs `TMDB_API_KEY` for most titles), and send a
test alert. Picks are saved in `settings.json` beside `state.json`.
Expose the page only on a private network, for example behind a reverse proxy
on Tailscale. Publish the container's port on 127.0.0.1 only, and set
`ALLOWED_HOSTS` to the name the page is reached by, so a web page elsewhere can't
reach it by rebinding its own domain to your server.

**Favourites** groups starred films by availability. Its ten-week timeline
shows dates for upcoming local films. The blue highlight marks the first
24 hours after Showtime first spotted the current set of screenings for an
upcoming film. Screenings already present at initial setup are excluded.

Open a film to see screening dates, formats and availability. Select a time
to open the cinema's booking page or download a calendar event. Upcoming
release dates can also be saved as all-day reminders. Neither action books
tickets.

Once a starred film has tickets on sale you can mark it **Booked**, on its page or with the
ticket button on its Favourites row. Booked labels the film and skips its final-week message; the
star and every other alert stay. Marks are saved in `settings.json` with the
watchlist. Starred films whose run ended a week or more ago move to a
collapsed Past group on Favourites by themselves, and come back with a new run.

The button at the top right switches between light and dark. Settings saves theme,
motion, poster size and opening period on this device, and Films remembers its grid or list
layout. The cinema filter, Popular, the Favourites filter and the chosen day are in the page's
address, so a reload or a shared link keeps them. The owner's alert preferences and watchlist stay on the server. You can
download a JSON copy of your favourites from Settings.

With a [TMDB](https://www.themoviedb.org/settings/api) key, the page also marks
re-releases, such as an old film back for an anniversary, with the year it first
came out, and lists them under **Re-releases**: the ones on sale, then the anniversaries
still to come. One that's showing now stays in **Showing now**. It also fills in posters ODEON lacks; a film with neither uses the poster of a cinema showing it. Lookups are cached in `tmdb-cache.json`
beside `state.json`. Without a key, local listings, stars and booking alerts still work.

### Sharing it

Set `OWNER_PASSWORD` to share the page with other people. You sign in once per device, in
Settings, for a year. Everyone else is a guest: they can browse everything and
star films or mark them Booked, but those picks stay in their own browser and never send an
alert. A guest can't see your stars, marks or alert settings, or change them. Their listings
start with your choice of events and Indian-language films, which they can change for themselves.

Changing the password signs every device out. Ten wrong tries pause signing in for up to
15 minutes, for whoever made them; devices already signed in carry on. Tries are counted by
network address, and a device that has signed in before has a count of its own. Behind a proxy
or Docker, guests and new devices can all share one address, so someone else's wrong tries can still
hold up signing in on a new device. Without `OWNER_PASSWORD` there's no login, and
anyone who can open the page can change your stars and settings.

The login guards your picks, not the page. Guests can still see which cinemas you follow, so
keep the page on a private network, and use HTTPS or Tailscale so the password isn't sent in the clear.

### Other cinemas

Showtime can show other local cinemas beside your ODEON. Each film still appears
once: its card says where it's on, and its page groups the times by cinema, with
how full each showing is where the cinema says, and links to that cinema's own
booking page. **All cinemas** above the listings narrows everything to the ones
you choose, saved per device. Alerts stay with ODEON: another cinema never
triggers one.

**Cinemas** shows them on a map with a list underneath. Pick one to see its films and
times a day at a time.

List them in `cinemas.json` beside `state.json`:

```json
{
  "odeon": { "logo": "odeon.svg", "wordmark": true, "colours": ["#112233", "#ffffff"], "at": [10.5, 20.25] },
  "cinemas": [
    { "name": "Grand Chain", "type": "boxoffice", "url": "https://grand.example", "site": "X0ABC", "logo": "grand.svg", "wordmark": true },
    { "name": "The Picture House", "short": "Picture House", "type": "spektrix", "url": "https://picture.example/whats-on/", "exclude": ["quiz"] },
    { "name": "Road Cinema", "type": "jacro", "url": "https://road.example/" }
  ]
}
```

`type` is the kind of website the cinema has:

- `boxoffice`: the Boxoffice (Webedia) platform several chains use. `site` is the
  cinema's id, found in the page's own requests to `/api/gatsby-source-boxofficeapi/`.
- `spektrix`: a what's-on page with Spektrix booking buttons and seat counts.
- `jacro`: a listing page made by the Jacro WordPress plugin. It gives no seat counts.
- `glitterfish`: a site made by Glitterfish, whose pages load
  `/resource/services/miniguide/data.ashx`. It says when a showing is sold out, but not how full one is.
- `showtimes`: [showtimes-api.com](https://showtimes-api.com), for a cinema whose own site
  can't be read. Needs a free `SHOWTIMES_API_TOKEN`, and the cinema's id there as `site`
  (listed by `GET /v5/cinemas?country=GB`). It says when a showing is sold out, but not how full
  one is. The free plan allows 200 requests a week, so it's read about twice a day and
  kept in `cinemas-cache.json` across restarts. Several such cinemas share the allowance: each is
  read once a day at most, and the ones with the longest programmes every few days.

`short` is the name used on small labels. `exclude` leaves out listings whose title
matches, and `events` files them with opera and theatre broadcasts. A `logo` is
an SVG, PNG or WebP in a `logos` folder beside the file, with a transparent
background. `colours` gives the logo's own two, the mark then the background it sits
on. Give only the background for a logo of several colours, which is then drawn as it
is. Without `colours` it's drawn in the page's text colour. Set `wordmark` when the logo
already spells the name. If it's too long to read on a round map pin, `initial` is the
share of its width its first letter takes (say `0.1`), and the pin shows that letter.
`pin` is a separate logo file for the pin instead.
Logos aren't included: they belong to the cinemas. A mistake in the file stops Showtime at startup with a message saying what
to fix.

Each cinema's own site is read every two hours, and again when you open one of its films if the
times are over 15 minutes old. An outage keeps the last times for up to 24 hours. Check a cinema's terms before
adding it.

To see where a film is on in IMAX 70mm, list the cinemas that can project it under `imax`,
however far away they are:

```json
"imax": [
  { "name": "Far Screen", "place": "Farville", "type": "showtimes", "url": "https://far.example", "site": "123", "screen": "^imax" }
]
```

An **IMAX 70mm** page then appears in the menu, listing every film on at those cinemas, soonest
first, with their times and a link to each cinema's website. A film's own page has a section
with the same times and booking links. Sold-out showings are counted but not listed. These
cinemas add no films to the other listings, aren't on the map or in the cinema filter, and never
trigger an alert. Only `showtimes` cinemas can be listed. `screen`
matches the name of the one screen to show, and `place` is a line under the cinema's name.
The free plan doesn't say which showings are on film, so check when you book.

For the map, give each cinema its `at`, as latitude and longitude, and make the
background once from OpenStreetMap for the area around them:

```sh
node scripts/make-map.mjs <south,west,north,east> map.json
```

Put `map.json` beside `cinemas.json`. The page draws it itself, so no map service sees
where you are. Without it, the Cinemas page is the list alone. Map data is
© OpenStreetMap contributors, under the
[Open Database Licence](https://www.openstreetmap.org/copyright).

### Films not on sale yet

With `TMDB_API_KEY` configured, type a title to filter the listings as usual.
If nothing matches, the title is sent to TMDB when you pause typing, to find films
no cinema lists yet. When something does match, press Enter or choose
**Search all films** to look there too. Star one to follow it by TMDB ID. The server verifies
the film and saves it in `settings.json`. When an ODEON listing matches, it takes
the place of the saved film. Unstarring it also removes the follow.

New stars on ODEON listings also use the film's TMDB ID when available, so an
anniversary edition can match even if its title changes. Older title-only stars
and films with no known ID still use the ODEON title. A replacement run can
trigger another alert when every currently advertised date is new.

**Upcoming** also lists films with a UK cinema date in the next 180 days, under
**Not at your cinemas yet** in each month. The server loads them on demand and
caches them in memory for 12 hours. UK dates can change and don't guarantee a
screening near you.

The web app also checks the [Film Distributors’ Association schedule](https://filmdistributorsassociation.com/release-schedule/all-future-releases/)
every 12 hours. UK and Ireland listings with matching titles and edition years
or cinema dates appear on the relevant film. Other dated re-releases join
**Re-releases**.
An outage keeps the last schedule for up to 24 hours. Settings says so
while the schedule isn't answering.

Showtime looks re-releases up on TMDB by title, and by year for anniversary
editions. A unique match gets its poster and can be starred. For the others, search
to choose the edition.

For films followed through TMDB, Showtime checks UK theatrical and limited
theatrical dates daily, up to four films per check. The first lookup establishes
the baseline. A newly added UK date triggers a separate heads-up. A date
replaced in the same check updates the guide silently. Turn off **Alert me when a
starred film gets a UK release date** in Settings to keep the dates on the page without receiving those
messages. Muting these alerts also cancels any pending UK update. Only local
screenings trigger the booking alert. Matching depends on ODEON's title and
release year, so ambiguous remakes and unusual listing names can still be missed.

With an [MDBList](https://mdblist.com/preferences/#api) key as well (free, 1,000
requests a day), each film in the lists shows its Rotten Tomatoes critics' score and
its Letterboxd score, and a film's sheet adds IMDb and the Rotten Tomatoes audience, whether
or not a cinema lists it yet. Each score there opens the film on that site.
Opening the page is what refreshes them: one request covers every film that's due
(daily for new releases, every three days for the rest and weekly for re-releases),
and they are cached in `ratings-cache.json` for up to a week.

BBFC symbols come from ODEON's CDN. The Dolby and IMAX marks are public-domain
vectors from Wikimedia Commons. The IMDb, Rotten Tomatoes and Letterboxd marks come
from [Simple Icons](https://simpleicons.org) (CC0). All are trademarks of their owners.

If checks keep failing for three hours, it posts a warning. When checks work again, it posts a recovery message.

### Why a home server and not GitHub Actions

Cloudflare in front of odeon.co.uk returns 403 to datacenter IPs, including
GitHub's runners, even with a browser TLS fingerprint. It also rejects Node's
own HTTP client on fingerprint alone. From a home connection, curl with a
browser User-Agent works. The image uses
[curl-impersonate](https://github.com/lexiforest/curl-impersonate) (Chrome 150
profile) to be safe.

## Configuration (environment)

| Variable | Default | |
|---|---|---|
| `CINEMAS` | `config.json` | Comma-separated site ids. Find yours with `node src/cinemas.mjs <town>`. |
| `WEBHOOK_URL` | none | Discord incoming webhook. If unset, alerts are printed to the log. Slack webhooks aren't supported: Showtime refuses to start with one. |
| `CHECK_EVERY_MINUTES` | `5` | Loop interval. Each check is one small request per cinema. |
| `FAST_CHECK_WINDOW` | `Tue,Wed 15:00-20:00` | When to check more often, in London time. `off` disables it. |
| `FAST_CHECK_EVERY_MINUTES` | `1` | Loop interval inside that window. |
| `CATALOGUE_EVERY_MINUTES` | `30` | How often the full film catalogue is refreshed. |
| `ALERT_AFTER_FAILURES` | after three hours | Consecutive failures before the warning is posted. Unset, the warning comes after three hours of failures. |
| `STATE_FILE` | `./state.json` (`/app/data/state.json` in the image) | Seen-films store. |
| `SETTINGS_FILE` | `settings.json` beside `STATE_FILE` | Watchlist and the alert-for-all switch (off unless saved on). |
| `PORT` | `8080` | Watchlist page port in `--loop` mode. `0` turns it off. |
| `ALLOWED_HOSTS` | any | Comma-separated host names the page answers to, each optionally with a port, e.g. `showtime.example.com`. Other `Host` headers get a 421. `localhost` and `127.0.0.1` always work. Unset, any host is accepted and a warning is logged at startup. |
| `OWNER_PASSWORD` | none | Your password for the page, described under [Sharing it](#sharing-it). Unset, there's no login. |
| `CURL_BIN` | `curl` (`curl_chrome150` in the image) | curl used to fetch ODEON's guest token. Point it at a [curl-impersonate](https://github.com/lexiforest/curl-impersonate) wrapper where Cloudflare blocks plain curl. |
| `TMDB_API_KEY` | none | TMDB API key or read access token, for re-release detection. |
| `TMDB_CACHE_FILE` | `tmdb-cache.json` beside `STATE_FILE` | TMDB lookup cache. |
| `SHOWTIMES_API_TOKEN` | none | showtimes-api.com token, for cinemas of type `showtimes`. |
| `MDBLIST_API_KEY` | none | MDBList key, for review scores. Needs `TMDB_API_KEY` too. |
| `RATINGS_CACHE_FILE` | `ratings-cache.json` beside `STATE_FILE` | Review score cache. |
| `CINEMAS_FILE` | `cinemas.json` beside `STATE_FILE` | Other local cinemas to show, described under [Other cinemas](#other-cinemas). Without the file, Showtime shows ODEON alone. |
| `RELEASE_LOG_FILE` | `releases.jsonl` beside `STATE_FILE` | When each film and screening date first appeared. |

A `.env` file next to `package.json` is loaded if it exists. Copy [.env.example](.env.example) to start one.

## Running

```sh
docker build -t showtime:0.22.2 .
docker run -d --name showtime --restart unless-stopped -p 127.0.0.1:8070:8080 \
  -e ALLOWED_HOSTS=showtime.example.com \
  --env-file .env -v /path/to/data:/app/data showtime:0.22.2
```

Binding to `127.0.0.1` keeps the page off the local network; a reverse proxy on the
same host, such as Caddy serving `showtime.example.com`, forwards to it. The proxy
must pass the original `Host` header (Caddy does by default).

The image's health check asks `/healthz`. It reports `starting` until the first check
succeeds, and fails with a reason once no check has succeeded for three check
intervals (at least 10 minutes). On `docker stop`, a check in progress gets up to
8 seconds to finish, so alerts aren't cut off half sent.

The data directory must be writable by uid 950. Without Docker, you need Node 20.12
or later and curl on your PATH:

```sh
node src/main.mjs --dry-run   # one check; print, post nothing, save nothing
node src/main.mjs             # one check
node src/main.mjs --loop      # forever
```

The page's CSS is compiled from `src/ui/input.css` with Tailwind and daisyUI. The
image does this itself. To run the page outside Docker, build it once:

```sh
npm ci && npm run build:css
```

Run `npm test` with Node 20.12 or later. The tests use temporary files and
simulated services, so they can run offline without credentials. `npm run typecheck`
checks the JSDoc types with TypeScript, fetched by npx.
