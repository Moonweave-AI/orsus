# syntax=docker/dockerfile:1.7
# orsus/env-gui: env-core plus Chromium, a virtual display, VNC, an Xfce desktop, input and accessibility tools, fonts, LibreOffice, Pandoc, and diagram tools.
# The display, VNC, and Chromium are installed but not started; the environment service starts them on first use.
ARG PARENT_IMAGE
FROM ${PARENT_IMAGE}
ARG SOURCE_DATE_EPOCH
USER root
ENV DEBIAN_FRONTEND=noninteractive

RUN set -eu; \
    stamp="$(date -u -d "@${SOURCE_DATE_EPOCH}" +%Y%m%dT%H%M%SZ)"; \
    printf 'deb http://snapshot.debian.org/archive/debian/%s/ bookworm main\ndeb http://snapshot.debian.org/archive/debian-security/%s/ bookworm-security main\n' "$stamp" "$stamp" > /etc/apt/sources.list; \
    apt-get -o Acquire::Check-Valid-Until=false -o Acquire::Retries=5 update; \
    apt-get install -y --no-install-recommends \
      chromium xvfb x11vnc novnc websockify xfce4 xfce4-terminal dbus dbus-x11 xdotool imagemagick thunar libgtk-3-bin \
      python3 python3-gi gir1.2-atspi-2.0 at-spi2-core \
      fonts-liberation fonts-noto-cjk fonts-noto-color-emoji \
      libreoffice-writer libreoffice-calc libreoffice-impress pandoc graphviz plantuml; \
    # Logs and caches that hold timestamps or run order would make two builds differ.
    rm -rf /var/lib/apt/lists/* /var/log/apt /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache

# The managed Chromium policy is part of the image: root-owned, not writable by `agent`, and on the read-only root
# file system of a container, so no process the Agent runs can weaken it. browser-use-env only reads it.
RUN mkdir -p /etc/chromium/policies/managed && chmod 0755 /etc/chromium /etc/chromium/policies /etc/chromium/policies/managed
COPY --chown=root:root --chmod=0444 chromium-policy.json /etc/chromium/policies/managed/orsus-profile.json

ENV DISPLAY=:99 \
    DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/orsus-dbus.sock \
    CHROMIUM_USER_DATA_DIR=/workspace/.chromium-profile \
    CHROMIUM_CDP_PORT=9222 \
    VNC_PORT=5900 \
    NOVNC_PORT=6080 \
    ORSUS_CONTROL_PORT=17700
USER agent
