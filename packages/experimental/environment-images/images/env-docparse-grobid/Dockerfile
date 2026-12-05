# syntax=docker/dockerfile:1.7
# cantilune/env-docparse-grobid: env-gui plus GROBID 0.9.1 (CRF models only) with its JDK and the docparse MCP server.
# GROBID's pdfalto needs glibc 2.38 and env-gui is Debian bookworm (glibc 2.36), so the layer copies the Ubuntu 24.04 loader and
# libc beside GROBID and starts pdfalto through them. GROBID, its models, and the JDK come from the digest-pinned upstream image;
# nothing is fetched when the image runs.
ARG PARENT_IMAGE
ARG GROBID_IMAGE
FROM ${GROBID_IMAGE} AS grobid

FROM ${PARENT_IMAGE}
ARG SOURCE_DATE_EPOCH
USER root
ENV DEBIAN_FRONTEND=noninteractive

RUN set -eu; \
    stamp="$(date -u -d "@${SOURCE_DATE_EPOCH}" +%Y%m%dT%H%M%SZ)"; \
    printf 'deb http://snapshot.debian.org/archive/debian/%s/ bookworm main\ndeb http://snapshot.debian.org/archive/debian-security/%s/ bookworm-security main\n' "$stamp" "$stamp" > /etc/apt/sources.list; \
    apt-get -o Acquire::Check-Valid-Until=false -o Acquire::Retries=5 update; \
    apt-get install -y --no-install-recommends libfontconfig1; \
    rm -rf /var/lib/apt/lists/* /var/log/apt /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache

COPY --from=grobid /opt/grobid /opt/grobid
COPY --from=grobid /opt/java/openjdk /opt/java/openjdk
COPY --from=docparse --chmod=0555 pdfalto-wrapper.sh /opt/grobid/compat/pdfalto-wrapper.sh
RUN --mount=type=bind,from=grobid,source=/,target=/grobid set -eu; \
    triplet="$(uname -m)-linux-gnu"; \
    mkdir -p /opt/grobid/compat/lib; \
    cp -L "/grobid/usr/lib/$triplet/libc.so.6" "/grobid/usr/lib/$triplet/libm.so.6" /opt/grobid/compat/lib/; \
    set -- /grobid/usr/lib/"$triplet"/ld-linux-*.so.*; \
    cp -L "$1" /opt/grobid/compat/ld.so; \
    chmod 0555 /opt/grobid/compat/ld.so; \
    for dir in /opt/grobid/grobid-home/pdfalto/lin-64 /opt/grobid/grobid-home/pdfalto/lin_arm-64; do \
      [ -f "$dir/pdfalto" ] || continue; \
      mv "$dir/pdfalto" "$dir/pdfalto.real"; \
      cp /opt/grobid/compat/pdfalto-wrapper.sh "$dir/pdfalto"; \
    done

COPY --from=docparse --chmod=0555 docparse-mcp-server.mjs grobid-adapter.mjs /opt/cantilune/docparse/
COPY --chmod=0444 docparse.json /opt/cantilune/docparse/docparse.json
USER agent
