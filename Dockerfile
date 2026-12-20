# Stage 1: compile the page's CSS (Tailwind + daisyUI). Only app.css leaves this stage.
FROM node:26.15.1-trixie-slim AS css
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY src/ui ./src/ui
RUN npm run build:css

# Stage 2: the runtime. glibc base: the curl-impersonate release binary is built against glibc, not musl.
FROM node:26.15.1-trixie-slim

# ODEON's Cloudflare blocks ordinary HTTP clients, so the guest token is fetched with
# curl-impersonate's Chrome profile (the same tool and version the odeon_uk gem pins).
ARG CURL_IMPERSONATE=v2.2.3
ARG CURL_IMPERSONATE_SHA256=ca7c8aae49e33260d3a2400db16c7737aaf04692d606a843502056b42990f989
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl tini \
    && f="curl-impersonate-${CURL_IMPERSONATE}.x86_64-linux-gnu.tar.gz" \
    && curl -sSfLO "https://github.com/lexiforest/curl-impersonate/releases/download/${CURL_IMPERSONATE}/$f" \
    && echo "${CURL_IMPERSONATE_SHA256}  $f" | sha256sum -c - \
    && mkdir -p /opt/curl-impersonate \
    && tar -xzf "$f" -C /opt/curl-impersonate curl-impersonate curl_chrome150 \
    && rm "$f" \
    && apt-get purge -y curl && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

ENV CURL_BIN=/opt/curl-impersonate/curl_chrome150 \
    STATE_FILE=/app/data/state.json \
    NODE_ENV=production

WORKDIR /app
COPY package.json config.json ./
COPY src ./src
COPY --from=css /build/src/ui/app.css ./src/ui/app.css
RUN mkdir -p /app/data && chown 950:950 /app/data

EXPOSE 8080
USER 950:950
# /healthz fails once checks have stopped succeeding. Node, because the image keeps no plain curl.
# With PORT=0 there's no page to ask, so the check passes.
HEALTHCHECK --interval=60s --timeout=10s --start-period=120s --retries=3 \
    CMD ["node", "-e", "const p = process.env.PORT || '8080'; if (p === '0') process.exit(0); fetch('http://127.0.0.1:' + p + '/healthz', { signal: AbortSignal.timeout(8000) }).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/main.mjs", "--loop"]
