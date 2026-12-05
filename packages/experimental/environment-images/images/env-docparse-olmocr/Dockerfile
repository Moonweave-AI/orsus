# syntax=docker/dockerfile:1.7
# cantilune/env-docparse-olmocr: env-gpu plus olmOCR 0.4.27 with its vLLM backend from a hash-pinned lock, the olmOCR-2 FP8
# model fetched at build time at a pinned Hugging Face revision, and the docparse MCP server. It needs an NVIDIA GPU, so it is
# declared and not built by default (no catalog report).
ARG PARENT_IMAGE
FROM ${PARENT_IMAGE}
ARG SOURCE_DATE_EPOCH
USER root
ENV UV_CACHE_DIR=/tmp/uv-cache UV_PYTHON_INSTALL_DIR=/opt/uv-python UV_PYTHON_PREFERENCE=only-managed UV_LINK_MODE=copy

RUN --mount=type=bind,from=docparse,source=/,target=/docparse set -eu; \
    uv venv --python 3.12 /opt/docparse/venv; \
    uv pip install --python /opt/docparse/venv/bin/python --require-hashes --no-deps -r /docparse/olmocr.requirements.lock; \
    rm -rf /tmp/uv-cache

RUN set -eu; \
    HF_HOME=/opt/docparse/hf /opt/docparse/venv/bin/python -c "from huggingface_hub import snapshot_download; snapshot_download('allenai/olmOCR-2-7B-1025-FP8', revision='40bd7202494b8264ee17ada08b401b5aab7a9ce1', local_dir='/opt/docparse/models/olmocr')"; \
    rm -rf /opt/docparse/hf; \
    chmod -R a+rX /opt/docparse
ENV HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1

COPY --from=docparse --chmod=0555 docparse-mcp-server.mjs olmocr-adapter.py /opt/cantilune/docparse/
COPY --chmod=0444 docparse.json /opt/cantilune/docparse/docparse.json
USER agent
