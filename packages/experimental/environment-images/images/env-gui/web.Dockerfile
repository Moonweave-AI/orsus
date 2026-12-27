# syntax=docker/dockerfile:1.7
# Adds Orsus Web (the `desktop-web` service) on top of a built env-gui. build-local.sh applies it, so every release
# image carries the launcher. Packages come from the same snapshot sources as env-gui.
ARG PARENT_IMAGE
FROM ${PARENT_IMAGE}
USER root
RUN set -eu; \
    apt-get -o Acquire::Check-Valid-Until=false -o Acquire::Retries=5 update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends gir1.2-webkit2-4.1; \
    rm -rf /var/lib/apt/lists/* /var/log/apt /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache
COPY --chown=root:root --chmod=0555 orsus-web /usr/local/bin/orsus-web
COPY --chown=root:root --chmod=0444 orsus-web.desktop /usr/share/applications/orsus-web.desktop
RUN /usr/local/bin/orsus-web --check
USER agent
