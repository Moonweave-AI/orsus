# syntax=docker/dockerfile:1.7
# cantilune/env-gui: env-core plus Chromium, a virtual display, VNC, fonts, LibreOffice, Pandoc, and diagram tools.
# The display, VNC, and Chromium are installed but not started; the environment service starts them on first use.
ARG PARENT_IMAGE
FROM ${PARENT_IMAGE}
ARG SOURCE_DATE_EPOCH
USER root
ENV DEBIAN_FRONTEND=noninteractive

RUN set -eu; \
    stamp="$(date -u -d "@${SOURCE_DATE_EPOCH}" +%Y%m%dT%H%M%SZ)"; \
    printf 'deb http://snapshot.debian.org/archive/debian/%s/ bookworm main\ndeb http://snapshot.debian.org/archive/debian-security/%s/ bookworm-security main\n' "$stamp" "$stamp" > /etc/apt/sources.list; \
    apt-get -o Acquire::Check-Valid-Until=false update; \
    apt-get install -y --no-install-recommends \
      chromium xvfb x11vnc openbox \
      fonts-liberation fonts-noto-cjk fonts-noto-color-emoji \
      libreoffice-writer libreoffice-calc libreoffice-impress pandoc graphviz plantuml; \
    rm -rf /var/lib/apt/lists/*

ENV DISPLAY=:99
USER agent
