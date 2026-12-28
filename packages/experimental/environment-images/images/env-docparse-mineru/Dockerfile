# syntax=docker/dockerfile:1.7
# orsus/env-docparse-mineru: env-gui plus MinerU 2.7.6 (pipeline backend) on CPU PyTorch from a hash-pinned lock, the
# PDF-Extract-Kit models fetched at build time at a pinned Hugging Face revision, and the docparse MCP server. MinerU 4.x is a
# different product (a document service with remote parse tiers) and is not used. The image selects local models, so a parse
# never reaches the network.
ARG PARENT_IMAGE
FROM ${PARENT_IMAGE}
ARG SOURCE_DATE_EPOCH
USER root
ENV UV_CACHE_DIR=/tmp/uv-cache UV_PYTHON_INSTALL_DIR=/opt/uv-python UV_PYTHON_PREFERENCE=only-managed UV_LINK_MODE=copy

RUN --mount=type=bind,from=docparse,source=/,target=/docparse set -eu; \
    uv venv --python 3.12 /opt/docparse/venv; \
    uv pip install --python /opt/docparse/venv/bin/python --torch-backend cpu --require-hashes --no-deps -r /docparse/mineru.requirements.lock; \
    rm -rf /tmp/uv-cache

RUN set -eu; \
    HF_HOME=/opt/docparse/hf /opt/docparse/venv/bin/python -c "from huggingface_hub import snapshot_download; snapshot_download('opendatalab/PDF-Extract-Kit-1.0', revision='ed6b654c018d742e65a17671e379c5e6ecc87ec9', local_dir='/opt/docparse/models/pdf-extract-kit', allow_patterns=['models/Layout/YOLO/*', 'models/MFD/YOLO/*', 'models/MFR/unimernet_hf_small_2503/*', 'models/OCR/paddleocr_torch/*', 'models/TabRec/SlanetPlus/*', 'models/ReadingOrder/layout_reader/*'])"; \
    printf '{"models-dir": {"pipeline": "/opt/docparse/models/pdf-extract-kit", "vlm": ""}, "config_version": "1.3.1"}\n' > /opt/docparse/mineru.json; \
    rm -rf /opt/docparse/hf; \
    chmod -R a+rX /opt/docparse
ENV MINERU_MODEL_SOURCE=local MINERU_TOOLS_CONFIG_JSON=/opt/docparse/mineru.json HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1

COPY --from=docparse --chmod=0555 docparse-mcp-server.mjs mineru-adapter.py /opt/orsus/docparse/
COPY --chmod=0444 docparse.json /opt/orsus/docparse/docparse.json
USER agent
