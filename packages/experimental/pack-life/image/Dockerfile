# syntax=docker/dockerfile:1.7
# Image layer of the life pack: system tools only. Language stacks come from the pixi or uv lockfiles
# over the shared /cache volume. PARENT_IMAGE is the digest-pinned env-core or env-gui reference from the catalog.
ARG PARENT_IMAGE
FROM ${PARENT_IMAGE}
USER root
ENV DEBIAN_FRONTEND=noninteractive

# Add system packages here, in one RUN that cleans /var/lib/apt/lists.

USER agent
