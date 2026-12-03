# syntax=docker/dockerfile:1.7
# cantilune/env-gpu: env-core plus the CUDA runtime libraries; the host driver libraries are injected by the container runtime.
ARG PARENT_IMAGE
ARG CUDA_IMAGE
FROM ${CUDA_IMAGE} AS cuda

FROM ${PARENT_IMAGE}
USER root
# The trailing slash makes BuildKit follow the `/usr/local/cuda` symlink to the versioned directory.
COPY --from=cuda /usr/local/cuda/ /usr/local/cuda/
RUN echo /usr/local/cuda/lib64 > /etc/ld.so.conf.d/cuda.conf && ldconfig
ENV PATH=/usr/local/cuda/bin:${PATH} NVIDIA_VISIBLE_DEVICES=all NVIDIA_DRIVER_CAPABILITIES=compute,utility
USER agent
