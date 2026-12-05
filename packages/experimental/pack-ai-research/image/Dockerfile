# syntax=docker/dockerfile:1.7
# Image layer of the AI research pack: system tools and TeX/Quarto publishing stack only.
# Language and ML stacks (PyTorch CPU/CUDA, optional JAX, MLflow, Optuna, DVC, Ray client,
# Hugging Face CLI, Jupyter) resolve from pixi.toml over the shared /cache volume.
# PARENT_IMAGE is the digest-pinned env-core (for VARIANT=cpu) or env-gpu (for VARIANT=cuda)
# reference from packages/experimental/environment-images/images/images.json.
ARG PARENT_IMAGE
ARG VARIANT=cpu
ARG TARGETARCH=amd64
ARG QUARTO_VERSION=1.6.42
ARG TECTONIC_VERSION=0.15.0

FROM ${PARENT_IMAGE}
USER root
ENV DEBIAN_FRONTEND=noninteractive

ARG VARIANT
ARG TARGETARCH
ARG QUARTO_VERSION
ARG TECTONIC_VERSION

# Validate build variant and install system tools, TeX Live with conference venue styles,
# latexmk, Tectonic, Quarto, and PDF/build utilities in a single layer.
RUN set -eu; \
    case "${VARIANT}" in \
      cpu|cuda) ;; \
      *) echo "Unsupported VARIANT=${VARIANT}; expected cpu or cuda" >&2; exit 1 ;; \
    esac; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      biber \
      build-essential \
      ca-certificates \
      cmake \
      curl \
      ghostscript \
      git \
      git-lfs \
      latexmk \
      libopenblas-dev \
      ninja-build \
      pkg-config \
      poppler-utils \
      texlive-bibtex-extra \
      texlive-fonts-extra \
      texlive-fonts-recommended \
      texlive-latex-base \
      texlive-latex-extra \
      texlive-latex-recommended \
      texlive-publishers \
      texlive-science; \
    if [ "${TARGETARCH}" = "arm64" ]; then \
      QUARTO_ARCH="arm64"; \
      TECTONIC_ARCH="aarch64-unknown-linux-gnu"; \
    else \
      QUARTO_ARCH="amd64"; \
      TECTONIC_ARCH="x86_64-unknown-linux-gnu"; \
    fi; \
    curl -fsSL "https://github.com/quarto-dev/quarto-cli/releases/download/v${QUARTO_VERSION}/quarto-${QUARTO_VERSION}-linux-${QUARTO_ARCH}.deb" -o /tmp/quarto.deb; \
    dpkg -i /tmp/quarto.deb; \
    rm -f /tmp/quarto.deb; \
    curl -fsSL "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%40${TECTONIC_VERSION}/tectonic-${TECTONIC_VERSION}-${TECTONIC_ARCH}.tar.gz" \
      | tar -xz -C /usr/local/bin tectonic; \
    chmod 0755 /usr/local/bin/tectonic; \
    git lfs install --system; \
    rm -rf /var/lib/apt/lists/* /var/log/apt /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache

# Cache-friendly shared volume directories mounted at /cache for multi-environment reuse.
ENV DSH_AI_RESEARCH_VARIANT=${VARIANT} \
    PIXI_ENVIRONMENT_NAME=${VARIANT} \
    PIXI_CACHE_DIR=/cache/pixi \
    UV_CACHE_DIR=/cache/uv \
    HF_HOME=/cache/huggingface \
    TORCH_HOME=/cache/torch \
    JAX_COMPILATION_CACHE_DIR=/cache/jax \
    DVC_CACHE_DIR=/cache/dvc \
    MLFLOW_TRACKING_URI=file:///cache/mlflow \
    JUPYTER_DATA_DIR=/cache/jupyter \
    TECTONIC_CACHE_DIR=/cache/tectonic

RUN mkdir -p \
      /cache/pixi \
      /cache/uv \
      /cache/huggingface \
      /cache/torch \
      /cache/jax \
      /cache/dvc \
      /cache/mlflow \
      /cache/jupyter \
      /cache/tectonic \
      /opt/cantilune/pack-ai-research \
 && chown -R agent:agent /cache /opt/cantilune/pack-ai-research

USER agent
