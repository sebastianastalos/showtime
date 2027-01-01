# Showtime

Alerts when a film becomes bookable at an ODEON cinema, and serves a watchlist page on port 8080. Node 20.12 or later, ES modules, no runtime npm dependencies. Dev dependencies are Tailwind and daisyUI, used only to compile `src/ui/app.css`.

## Setup

```sh
npm ci
npm run build:css
```

`src/ui/app.css` is gitignored. The Docker image builds it; a local `node src/main.mjs --loop` needs it for the page to look right.

Copy a `.env` next to `package.json` if you want settings loaded automatically. Do not commit `.env` or other secrets. This repository is public.

There is no `.env.example`. Names the process reads:

- `CINEMAS` (required to start; otherwise `config.json` must list site ids)
- `WEBHOOK_URL`
- `CHECK_EVERY_MINUTES`
- `FAST_CHECK_WINDOW`
- `FAST_CHECK_EVERY_MINUTES`
- `CATALOGUE_EVERY_MINUTES`
- `ALERT_AFTER_FAILURES`
- `STATE_FILE`
- `SETTINGS_FILE`
- `PORT`
- `ALLOWED_HOSTS`
- `OWNER_PASSWORD`
- `CURL_BIN`
- `TMDB_API_KEY`
- `TMDB_CACHE_FILE`
- `SHOWTIMES_API_TOKEN`
- `MDBLIST_API_KEY`
- `RATINGS_CACHE_FILE`
- `CINEMAS_FILE`
- `RELEASE_LOG_FILE`

`CINEMAS` is a comma-separated ODEON site id list. Find ids with `node src/cinemas.mjs <town>` from a network ODEON accepts. Optional keys (`TMDB_API_KEY`, `MDBLIST_API_KEY`, `SHOWTIMES_API_TOKEN`, `WEBHOOK_URL`, `OWNER_PASSWORD`) add posters, scores, extra cinemas, Discord posts, and a page login. Without `WEBHOOK_URL`, alerts print to the log.

ODEON's Cloudflare often returns 403 to datacenter IPs, including many cloud VMs, even with curl-impersonate. Tests do not call ODEON. A live check from this kind of host is expected to fail until it runs from a residential connection.

## Run and test

```sh
npm test                 # node --test; offline, no credentials
npm run typecheck        # JSDoc via TypeScript, fetched by npx
npm run dry-run          # one live check; print alerts, post nothing, save nothing
npm run check            # one live check
npm run watch            # loop, page on PORT (default 8080)
```

CI runs `npm ci` and `npm test` on Node 22 and 24. There is no separate lint script. `npm run typecheck` currently reports existing JSDoc errors; treat a clean test run as the required check unless you are fixing those types.

Docker:

```sh
docker build -t showtime:$(node -p "require('./package.json').version") .
```

The image listens on 8080, stores state in `/app/data`, and runs as uid 950.

## Versioning and releases

The version lives in `package.json`. A release bump commit updates that version and the matching `showtime:<version>` tags in the README Docker example, then a git tag `v<version>` is created (current: `0.22.2` / `v0.22.2`).

## Production

Production is built and run on Sebastian's TrueNAS NAS from this repository. The NAS builds a local image `showtime:<version>` and runs it with compose in a separate repo (`sebastianastalos/homelab`, `showtime/docker-compose.yml`): container port 8080, env from a `.env` file, data volume at `/app/data`, user `950:950`, 128 MB memory limit. Deployment to the NAS is manual and is not done from this environment.

A version bump or Dockerfile change here is what the next NAS image build will pick up. Do not publish or deploy Showtime from a cloud agent.
