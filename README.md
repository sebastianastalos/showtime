# Showtime

Posts to Discord or Slack when a new film becomes bookable at your ODEON cinema.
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
cached for two minutes. Selecting a time updates the booking link to that screening's seat or ticket picker on
odeon.co.uk. Screening dates ODEON added in the last 48 hours are marked as new.

Films it has already seen are kept in `state.json`. The first check for a cinema
records what is already listed without sending alerts. It posts one message that
names any upcoming releases already bookable. After that, a film gets one alert
the first time it has screenings there. On Discord the alert shows the poster,
rating and runtime, and the showtimes for the first three days, grouped by format,
with each time linking to ODEON's seat picker.

ODEON publishes each film week (Friday to Thursday) on Tuesday at around 5pm, or on
Wednesday in a week with a bank holiday. Showtime checks every minute on Tuesday and
Wednesday afternoons, so it sees a release within a minute or so. When many films
get dates in the same week at once, it posts one "Times for … are out" message that
names the starred films showing that week. Every film and screening date is logged
as it first appears in `releases.jsonl` beside `state.json`, so the real pattern for
your cinema can be checked later. The `ignore` regexes in
[config.json](config.json) skip opera, ballet and theatre broadcasts.

### Watchlist

In `--loop` mode a small web page runs on port 8080. It reads like a cinema
listings guide: upcoming films from ODEON's catalogue, grouped by month and
opening date, with posters. Star the ones you care about. A starred film gets its
own ⭐ Discord message when it first gets screenings, so it stands out. Starring a
film that is already bookable offers a Book now link instead. Settings on the page
turn off alerts for other films, show opera and theatre events, and send a sample
alert. Picks are saved in `settings.json` beside `state.json`. The page has no
login, so expose it only on a private network, for example behind a reverse proxy
on Tailscale.

With a [TMDB](https://www.themoviedb.org/settings/api) key, the page also marks
re-releases, such as an old film back for an anniversary, with the year it first
came out, and can filter to just those. It also fills in posters ODEON lacks. Lookups are cached in `tmdb-cache.json`
beside `state.json`. Without a key everything else still works.

With an [MDBList](https://mdblist.com/preferences/#api) key as well (free, 1,000
requests a day), a film's sheet shows its IMDb, Rotten Tomatoes (critics and
audience) and Letterboxd scores. A film is looked up only when its sheet is opened,
and scores are cached for three days in `ratings-cache.json`.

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
| `WEBHOOK_URL` | none | Discord or Slack incoming webhook. If unset, alerts are printed to the log. |
| `CHECK_EVERY_MINUTES` | `5` | Loop interval. Each check is one small request per cinema. |
| `FAST_CHECK_WINDOW` | `Tue,Wed 15:00-20:00` | When to check more often, in London time. `off` disables it. |
| `FAST_CHECK_EVERY_MINUTES` | `1` | Loop interval inside that window. |
| `CATALOGUE_EVERY_MINUTES` | `30` | How often the full film catalogue is refreshed. |
| `ALERT_AFTER_FAILURES` | after three hours | Consecutive failures before the warning is posted. Unset, the warning comes after three hours of failures. |
| `STATE_FILE` | `./state.json` (`/app/data/state.json` in the image) | Seen-films store. |
| `SETTINGS_FILE` | `settings.json` beside `STATE_FILE` | Watchlist and the alert-for-all switch. |
| `PORT` | `8080` | Watchlist page port in `--loop` mode. `0` turns it off. |
| `TMDB_API_KEY` | none | TMDB API key or read access token, for re-release detection. |
| `TMDB_CACHE_FILE` | `tmdb-cache.json` beside `STATE_FILE` | TMDB lookup cache. |
| `MDBLIST_API_KEY` | none | MDBList key, for review scores. Needs `TMDB_API_KEY` too. |
| `RATINGS_CACHE_FILE` | `ratings-cache.json` beside `STATE_FILE` | Review score cache. |
| `RELEASE_LOG_FILE` | `releases.jsonl` beside `STATE_FILE` | When each film and screening date first appeared. |

A `.env` file next to `package.json` is loaded if it exists.

## Running

```sh
docker build -t showtime:0.9.0 .
docker run -d --name showtime --restart unless-stopped -p 8070:8080 \
  --env-file .env -v /path/to/data:/app/data showtime:0.9.0
```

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
