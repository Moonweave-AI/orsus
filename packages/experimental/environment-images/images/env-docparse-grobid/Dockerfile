# syntax=docker/dockerfile:1.7
# cantilune/env-docparse-grobid: env-gui plus GROBID 0.9.1 (CRF models only) with its JDK and the docparse MCP server.
# GROBID's pdfalto needs glibc 2.38 and env-gui is Debian bookworm (glibc 2.36), so the layer copies the Ubuntu 24.04 loader and
# the libraries pdfalto links beside GROBID and starts pdfalto through them. GROBID, its models, the JDK, and those libraries come
# from the digest-pinned upstream image; the layer runs no package manager and nothing is fetched when the image runs.
ARG PARENT_IMAGE
ARG GROBID_IMAGE
FROM ${GROBID_IMAGE} AS grobid

FROM ${PARENT_IMAGE}
USER root

COPY --from=grobid /opt/grobid /opt/grobid
COPY --from=grobid /opt/java/openjdk /opt/java/openjdk
COPY --from=docparse --chmod=0555 pdfalto-wrapper.sh /opt/grobid/compat/pdfalto-wrapper.sh
# The libraries are the ones `ldd` lists for pdfalto in the upstream image.
RUN --mount=type=bind,from=grobid,source=/,target=/grobid set -eu; \
    triplet="$(uname -m)-linux-gnu"; \
    mkdir -p /opt/grobid/compat/lib; \
    for lib in libc.so.6 libm.so.6 libfontconfig.so.1 libfreetype.so.6 libexpat.so.1 libz.so.1 libbz2.so.1.0 libpng16.so.16 libbrotlidec.so.1 libbrotlicommon.so.1; do \
      cp -L "/grobid/usr/lib/$triplet/$lib" /opt/grobid/compat/lib/; \
    done; \
    set -- /grobid/usr/lib/"$triplet"/ld-linux-*.so.*; \
    cp -L "$1" /opt/grobid/compat/ld.so; \
    chmod 0555 /opt/grobid/compat/ld.so; \
    for dir in /opt/grobid/grobid-home/pdfalto/lin-64 /opt/grobid/grobid-home/pdfalto/lin_arm-64; do \
      [ -f "$dir/pdfalto" ] || continue; \
      mv "$dir/pdfalto" "$dir/pdfalto.real"; \
      cp /opt/grobid/compat/pdfalto-wrapper.sh "$dir/pdfalto"; \
    done; \
    rm -rf /opt/grobid/grobid-home/tmp; \
    ln -s /tmp/grobid /opt/grobid/grobid-home/tmp

COPY --from=docparse --chmod=0555 docparse-mcp-server.mjs grobid-adapter.mjs /opt/cantilune/docparse/
COPY --chmod=0444 docparse.json /opt/cantilune/docparse/docparse.json
USER agent
