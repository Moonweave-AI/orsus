# syntax=docker/dockerfile:1.7
# Image layer of the finance pack: system tools and shared libraries only.
# Python quant stacks (numpy, pandas, scipy, statsmodels, scikit-learn, Qlib, vectorbt, QuantConnect LEAN,
# OpenBB, pandas-ta, AKShare, Baostock, CCXT public) resolve from pixi.toml over the shared /cache volume.
# PARENT_IMAGE is the digest-pinned env-core reference from packages/experimental/environment-images/images/images.json.
ARG PARENT_IMAGE
FROM ${PARENT_IMAGE}
USER root
ENV DEBIAN_FRONTEND=noninteractive

# System packages required by native quant extensions (OpenBLAS/LAPACK, HDF5, C/C++ build tools for Cython/Qlib,
# SQLite, ICU/OpenSSL for QuantConnect LEAN .NET runtime, and TA-Lib native headers).
RUN set -eu; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      build-essential \
      ca-certificates \
      cmake \
      libffi-dev \
      libhdf5-dev \
      libicu-dev \
      libopenblas-dev \
      libssl-dev \
      pkg-config \
      sqlite3; \
    rm -rf /var/lib/apt/lists/* /var/log/apt /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache

# Cache-friendly shared volume directories mounted at /cache for multi-environment reuse.
ENV PIXI_CACHE_DIR=/cache/pixi \
    UV_CACHE_DIR=/cache/uv \
    QLIB_CACHE_DIR=/cache/qlib \
    OPENBB_USER_DATA_DIRECTORY=/cache/openbb \
    LEAN_DATA_DIR=/cache/lean \
    NUMBA_CACHE_DIR=/cache/numba \
    DOTNET_CLI_TELEMETRY_OPTOUT=1

RUN mkdir -p \
      /cache/pixi \
      /cache/uv \
      /cache/qlib \
      /cache/openbb \
      /cache/lean \
      /cache/numba \
      /opt/cantilune/pack-finance \
 && chown -R agent:agent /cache /opt/cantilune/pack-finance

USER agent
