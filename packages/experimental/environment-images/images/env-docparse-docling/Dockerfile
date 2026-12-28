# syntax=docker/dockerfile:1.7
# orsus/env-docparse-docling: env-gui plus Docling 2.156.0 on CPU PyTorch from a hash-pinned lock, its layout, table,
# formula, and RapidOCR models downloaded at build time, and the docparse MCP server. The image sets HF_HUB_OFFLINE=1, so a
# parse never reaches the network.
ARG PARENT_IMAGE
FROM ${PARENT_IMAGE}
ARG SOURCE_DATE_EPOCH
USER root
ENV UV_CACHE_DIR=/tmp/uv-cache UV_PYTHON_INSTALL_DIR=/opt/uv-python UV_PYTHON_PREFERENCE=only-managed UV_LINK_MODE=copy

RUN --mount=type=bind,from=docparse,source=/,target=/docparse set -eu; \
    uv venv --python 3.12 /opt/docparse/venv; \
    uv pip install --python /opt/docparse/venv/bin/python --torch-backend cpu --require-hashes --no-deps -r /docparse/docling.requirements.lock; \
    rm -rf /tmp/uv-cache

# The model revisions are fixed by the Docling release; the download runs once here and the image reads /opt/docparse/models.
RUN set -eu; \
    HF_HOME=/opt/docparse/hf /opt/docparse/venv/bin/python -c "from pathlib import Path; from docling.utils.model_downloader import download_models; download_models(output_dir=Path('/opt/docparse/models'), with_layout=True, with_tableformer=True, with_code_formula=True, with_picture_classifier=False, with_rapidocr=True, with_easyocr=False, progress=False)"; \
    rm -rf /opt/docparse/hf; \
    chmod -R a+rX /opt/docparse
ENV HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1

COPY --from=docparse --chmod=0555 docparse-mcp-server.mjs docling-adapter.py /opt/orsus/docparse/
COPY --chmod=0444 docparse.json /opt/orsus/docparse/docparse.json
USER agent
