# syntax=docker/dockerfile:1.7
# Image layer of the build pack (construction, CAD, BIM): system tools only.
# Python/CAD/BIM/FEA libraries (CadQuery, build123d, IfcOpenShell, Open3D, FEniCS light, numpy, scipy)
# come from pixi.toml resolved over the shared /cache volume.
# PARENT_IMAGE is the digest-pinned env-core or env-gui reference from the environment-images catalog.
ARG PARENT_IMAGE
FROM ${PARENT_IMAGE}
USER root
ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    blender \
    calculix-ccx \
    freecad-python3 \
    gmsh \
    libgl1 \
    libglu1-mesa \
    libgmsh-dev \
    libxext6 \
    libxrender1 \
    openscad \
    xvfb \
  && rm -rf /var/lib/apt/lists/*

USER agent
