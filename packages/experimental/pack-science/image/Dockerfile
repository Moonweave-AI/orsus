# syntax=docker/dockerfile:1.7
# Image layer of the science pack: system tools and shared libraries only.
# Language stacks (RDKit, Biopython, Scanpy, Bioconductor, Nextflow, Lean 4 + Mathlib, SymPy, MuJoCo, Z3)
# resolve from pixi.toml over the shared /cache volume so a second environment installs from /cache.
# PARENT_IMAGE is the digest-pinned env-core reference from packages/experimental/environment-images/images/images.json.
ARG PARENT_IMAGE
FROM ${PARENT_IMAGE}
USER root
ENV DEBIAN_FRONTEND=noninteractive

# System packages required by Nextflow (JVM), MuJoCo/RDKit headless rendering (OSMesa/EGL/GL),
# HDF5/GSL/GMP native extensions (Scanpy, Bioconductor, Lean/Z3), and Graphviz.
RUN set -eu; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      default-jre-headless \
      graphviz \
      libegl1 \
      libgl1 \
      libglib2.0-0 \
      libgmp-dev \
      libgsl-dev \
      libhdf5-dev \
      libosmesa6 \
      libxrender1 \
      pkg-config; \
    rm -rf /var/lib/apt/lists/* /var/log/apt /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache

# Cache-friendly shared volume directories mounted at /cache for multi-environment reuse.
ENV PIXI_CACHE_DIR=/cache/pixi \
    UV_CACHE_DIR=/cache/uv \
    ELAN_HOME=/cache/elan \
    LAKE_CACHE_DIR=/cache/lake \
    MATHLIB_CACHE_DIR=/cache/mathlib \
    NEXTFLOW_HOME=/cache/nextflow \
    NXF_ASSETS=/cache/nextflow/assets \
    R_LIBS_USER=/cache/r-libs \
    MUJOCO_GL=osmesa

RUN mkdir -p \
      /cache/pixi \
      /cache/uv \
      /cache/elan \
      /cache/lake \
      /cache/mathlib \
      /cache/nextflow/assets \
      /cache/r-libs \
      /opt/cantilune/pack-science \
 && chown -R agent:agent /cache /opt/cantilune/pack-science

USER agent
