# syntax=docker/dockerfile:1.7
# Image layer of the design pack: system tools only (Inkscape CLI, vector rasterizers, fonts, and
# Playwright/Chromium native libraries). Node and Python language toolchains (SVGO, Playwright CLI,
# token build tools) resolve from pixi.toml over the shared /cache volume.
# PARENT_IMAGE is the digest-pinned env-gui (preferred for headless Chromium) or env-core reference from the catalog.
ARG PARENT_IMAGE
FROM ${PARENT_IMAGE}
ARG SOURCE_DATE_EPOCH
USER root
ENV DEBIAN_FRONTEND=noninteractive

RUN set -eu; \
    if [ -n "${SOURCE_DATE_EPOCH:-}" ]; then \
      stamp="$(date -u -d "@${SOURCE_DATE_EPOCH}" +%Y%m%dT%H%M%SZ)"; \
      printf 'deb http://snapshot.debian.org/archive/debian/%s/ bookworm main\ndeb http://snapshot.debian.org/archive/debian-security/%s/ bookworm-security main\n' "$stamp" "$stamp" > /etc/apt/sources.list; \
    fi; \
    apt-get -o Acquire::Check-Valid-Until=false -o Acquire::Retries=5 update; \
    apt-get install -y --no-install-recommends \
      inkscape librsvg2-bin fontconfig \
      fonts-inter fonts-dejavu-core fonts-liberation fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji \
      libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 \
      libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libpango-1.0-0 libcairo2 libasound2; \
    fc-cache -f; \
    rm -rf /var/lib/apt/lists/* /var/log/apt /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache

# Point Playwright at the system Chromium binary shipped by env-gui so language environments do not re-download browsers.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium

USER agent
