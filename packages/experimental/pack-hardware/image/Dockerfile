# syntax=docker/dockerfile:1.7
# Image layer of the hardware pack (circuits, EDA, embedded): system tools only.
# Python and language stacks come from pixi.toml over the shared /cache volume.
# PARENT_IMAGE is the digest-pinned env-core reference from the environment-images catalog.
ARG PARENT_IMAGE
ARG ZEPHYR_SDK_VERSION=0.17.0
ARG RENODE_VERSION=1.15.3
FROM ${PARENT_IMAGE}
USER root
ENV DEBIAN_FRONTEND=noninteractive \
    ZEPHYR_SDK_INSTALL_DIR=/opt/zephyr-sdk

# Install EDA, HDL simulation, SPICE simulation, KiCad CLI, QEMU, Renode, Zephyr SDK, PlatformIO, and Xyce system tools.
RUN set -eu; \
    apt-get -o Acquire::Retries=5 update; \
    apt-get install -y --no-install-recommends \
      autoconf automake bison build-essential ccache cmake device-tree-compiler dfu-util \
      flex g++ gcc gdb-multiarch gperf iverilog kicad kicad-libraries \
      libfftw3-dev libfl-dev liblapack-dev libopenmpi-dev libsuitesparse-dev libtool \
      mono-complete ngspice ninja-build openocd pkg-config \
      qemu-system-arm qemu-system-misc trilinos-all-dev verilator wget xz-utils yosys; \
    # Install Zephyr SDK (host tools + ARM/RISC-V toolchains) into /opt/zephyr-sdk.
    arch="$(uname -m)"; \
    case "$arch" in \
      x86_64) zarch="x86_64" ;; \
      aarch64|arm64) zarch="aarch64" ;; \
      *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    mkdir -p "${ZEPHYR_SDK_INSTALL_DIR}"; \
    wget -qO /tmp/zephyr-sdk.tar.xz \
      "https://github.com/zephyrproject-rtos/sdk-ng/releases/download/v${ZEPHYR_SDK_VERSION}/zephyr-sdk-${ZEPHYR_SDK_VERSION}_linux-${zarch}_minimal.tar.xz"; \
    tar -xf /tmp/zephyr-sdk.tar.xz --strip-components=1 -C "${ZEPHYR_SDK_INSTALL_DIR}"; \
    "${ZEPHYR_SDK_INSTALL_DIR}/setup.sh" -t arm-zephyr-eabi -t riscv64-zephyr-elf -h -c; \
    rm -f /tmp/zephyr-sdk.tar.xz; \
    # Install Renode portable runtime for deterministic MCU board simulation.
    mkdir -p /opt/renode; \
    wget -qO /tmp/renode.tar.gz \
      "https://github.com/renode/renode/releases/download/v${RENODE_VERSION}/renode-${RENODE_VERSION}.linux-portable.tar.gz"; \
    tar -xzf /tmp/renode.tar.gz --strip-components=1 -C /opt/renode; \
    ln -sf /opt/renode/renode /usr/local/bin/renode; \
    rm -f /tmp/renode.tar.gz; \
    # Install PlatformIO CLI into /opt/platformio via uv tool isolation (uses shared /cache/uv).
    uv tool install --python 3.12 --force platformio; \
    # Build or link Xyce when packaged in the mirror; record xyce availability marker.
    if apt-cache show xyce >/dev/null 2>&1; then \
      apt-get install -y --no-install-recommends xyce; \
    fi; \
    rm -rf /var/lib/apt/lists/* /var/log/apt /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache

ENV PATH="/opt/zephyr-sdk/arm-zephyr-eabi/bin:/opt/zephyr-sdk/riscv64-zephyr-elf/bin:/opt/renode:${PATH}"
USER agent
