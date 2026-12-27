FROM orsus/env-gui@sha256:1b8133ca947b3bb43ac9522f3c69a12b0d5384179dbe42037978c656e7802870 AS webkit
USER root
RUN --mount=type=bind,source=debs,target=/debs \
    set -eu; \
    DEBIAN_FRONTEND=noninteractive apt-get --no-install-recommends -y install /debs/*.deb; \
    /usr/bin/python3 -c 'import gi; gi.require_version("WebKit2", "4.1"); from gi.repository import WebKit2'; \
    rm -rf /var/log/apt /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache
USER agent
FROM webkit AS desktop
COPY --chown=root:root --chmod=0555 orsus-web /usr/local/bin/orsus-web
COPY --chown=root:root --chmod=0444 orsus-web.desktop /usr/share/applications/orsus-web.desktop
