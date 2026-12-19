# Showtime

Posts to Discord or Slack when a new film becomes bookable at your ODEON cinema.
It runs as a small container on a home server and checks every 30 minutes.

## How it works

Each check makes three requests to the Vista API behind odeon.co.uk. The approach is
borrowed from [andycroll/odeon_uk](https://github.com/andycroll/odeon_uk):

1. It reads the site's public guest token from `odeon.co.uk/my-account/`.
2. `film-screening-dates?siteIds=…` returns every film with screenings at the cinema.
3. `films` returns titles, release dates and runtimes.

Films it has already seen are kept in `state.json`. The first check for a cinema
records what is already listed without sending alerts. It posts one message that
names any upcoming releases already bookable. After that, a film gets one alert
the first time it has screenings there. The `ignore` regexes in
[config.json](config.json) skip opera, ballet and theatre broadcasts.

If six checks in a row fail, it posts a warning. That is three hours at the
default interval. When checks work again, it posts a recovery message.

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
| `CHECK_EVERY_MINUTES` | `30` | Loop interval. |
| `ALERT_AFTER_FAILURES` | `6` | Consecutive failures before the warning is posted. |
| `STATE_FILE` | `./state.json` (`/app/data/state.json` in the image) | Seen-films store. |

A `.env` file next to `package.json` is loaded if it exists.

## Running

```sh
docker build -t showtime:0.1.0 .
docker run -d --name showtime --restart unless-stopped \
  --env-file .env -v /path/to/data:/app/data showtime:0.1.0
```

The data directory must be writable by uid 950. Without Docker, you need Node 20.12
or later and curl on your PATH:

```sh
node src/main.mjs --dry-run   # one check; print, post nothing, save nothing
node src/main.mjs             # one check
node src/main.mjs --loop      # forever
```
