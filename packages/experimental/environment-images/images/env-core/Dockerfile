# syntax=docker/dockerfile:1.7
# cantilune/env-core: helper, shell tools, git, ripgrep, Node 22, uv with CPython 3.12, pixi.
# Every FROM and COPY --from reference arrives as a digest-pinned build argument.
ARG BASE_IMAGE
ARG NODE_IMAGE
ARG UV_IMAGE
ARG PIXI_IMAGE

FROM ${NODE_IMAGE} AS node
FROM ${UV_IMAGE} AS uv
FROM ${PIXI_IMAGE} AS pixi

FROM ${BASE_IMAGE}
ARG SOURCE_DATE_EPOCH
ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8

# Install packages from the Debian snapshot of the recipe's source date so a rebuild sees the same archive.
RUN set -eu; \
    stamp="$(date -u -d "@${SOURCE_DATE_EPOCH}" +%Y%m%dT%H%M%SZ)"; \
    rm -f /etc/apt/sources.list.d/debian.sources; \
    printf 'deb http://snapshot.debian.org/archive/debian/%s/ bookworm main\ndeb http://snapshot.debian.org/archive/debian-security/%s/ bookworm-security main\n' "$stamp" "$stamp" > /etc/apt/sources.list; \
    apt-get -o Acquire::Check-Valid-Until=false update; \
    apt-get install -y --no-install-recommends \
      bash ca-certificates coreutils curl diffutils findutils git jq less make openssh-client patch procps ripgrep tar unzip xz-utils; \
    rm -rf /var/lib/apt/lists/*

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
COPY --from=uv /uv /uvx /usr/local/bin/
COPY --from=pixi /usr/local/bin/pixi /usr/local/bin/pixi

# Shared per-owner cache volume mounts at /cache; both tools read their locations from the environment.
ENV UV_CACHE_DIR=/cache/uv PIXI_CACHE_DIR=/cache/pixi \
    UV_PYTHON_INSTALL_DIR=/opt/uv-python UV_PYTHON_PREFERENCE=only-managed UV_PYTHON_BIN_DIR=/usr/local/bin
RUN uv python install 3.12 --default

RUN useradd --uid 1000 --create-home --shell /bin/bash agent \
 && mkdir -p /workspace /cache /opt/cantilune \
 && chown agent:agent /workspace /cache

# The helper binary comes from the named build context `helper` (file `cantilune-helper`).
COPY --from=helper --chmod=0555 cantilune-helper /opt/cantilune/helper
RUN sha256sum /opt/cantilune/helper | cut -d' ' -f1 > /opt/cantilune/helper.sha256 \
 && chmod 0444 /opt/cantilune/helper.sha256

# The egress relay is the container's first process; the Docker provider runs it with `relayCommand`.
COPY --chmod=0555 egress-relay.mjs /opt/cantilune/egress-relay.mjs

USER agent
WORKDIR /workspace
CMD ["sleep", "infinity"]
