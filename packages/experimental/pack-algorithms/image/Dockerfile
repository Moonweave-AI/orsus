# syntax=docker/dockerfile:1.7
# Image layer of the algorithms pack: system tools only. Python stacks (OR-Tools, highspy, z3-solver, scipy,
# numpy, matplotlib) come from pixi.toml over the shared /cache volume. PARENT_IMAGE is the digest-pinned
# env-core reference from the catalog.
ARG PARENT_IMAGE
FROM ${PARENT_IMAGE}
USER root
ENV DEBIAN_FRONTEND=noninteractive

# C++23 toolchains (g++/clang++ with ASan, UBSan, TSan), Rust toolchain (rustc/cargo + criterion cache home),
# perf, FlameGraph scripts, Valgrind/Cachegrind, GNU time, and system solvers (z3, kissat, cadical, highs, scip).
RUN set -eu; \
    apt-get -o Acquire::Retries=5 update; \
    apt-get install -y --no-install-recommends \
      autoconf automake build-essential clang clang-tools cmake g++ gdb lld ninja-build pkg-config \
      libasan8 libubsan1 libtsan2 libc6-dbg \
      rustc cargo \
      linux-perf valgrind time perl \
      z3 libgmp-dev libboost-program-options-dev zlib1g-dev; \
    rm -rf /var/lib/apt/lists/* /var/log/apt /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache

# Install FlameGraph scripts and build/link system solvers (kissat, cadical, highs, scip) when packaged or fetched
# from pinned archives at image build time; binaries live under /usr/local/bin and caches under /cache.
ARG FLAMEGRAPH_REF=cd9ee4c4449775a2f867acf31c84b7fe4b132ad5
ARG KISSAT_VERSION=rel-4.0.2
ARG CADICAL_VERSION=rel-2.1.3
ARG HIGHS_VERSION=v1.9.0
ARG SCIP_VERSION=v921
ENV CARGO_HOME=/cache/cargo \
    RUSTUP_HOME=/cache/rustup \
    CRITERION_HOME=/cache/criterion \
    FLAMEGRAPH_DIR=/opt/flamegraph \
    PATH="/opt/flamegraph:/usr/local/bin:${PATH}"

RUN set -eu; \
    mkdir -p /opt/flamegraph /tmp/alg-build /cache/cargo /cache/criterion; \
    git clone --filter=blob:none --no-checkout https://github.com/brendangregg/FlameGraph.git /opt/flamegraph \
      && git -C /opt/flamegraph checkout --quiet "${FLAMEGRAPH_REF}" \
      && rm -rf /opt/flamegraph/.git \
      && ln -sf /opt/flamegraph/stackcollapse-perf.pl /usr/local/bin/stackcollapse-perf.pl \
      && ln -sf /opt/flamegraph/flamegraph.pl /usr/local/bin/flamegraph.pl; \
    # Build Kissat SAT solver
    git clone --depth 1 --branch "${KISSAT_VERSION}" https://github.com/arminbiere/kissat.git /tmp/alg-build/kissat \
      && (cd /tmp/alg-build/kissat && ./configure --compact && make -j"$(nproc)" && install -m 0755 build/kissat /usr/local/bin/kissat); \
    # Build CaDiCaL SAT solver
    git clone --depth 1 --branch "${CADICAL_VERSION}" https://github.com/arminbiere/cadical.git /tmp/alg-build/cadical \
      && (cd /tmp/alg-build/cadical && ./configure && make -j"$(nproc)" && install -m 0755 build/cadical /usr/local/bin/cadical); \
    # Build HiGHS LP/MIP solver
    git clone --depth 1 --branch "${HIGHS_VERSION}" https://github.com/ERGO-Code/HiGHS.git /tmp/alg-build/highs \
      && cmake -S /tmp/alg-build/highs -B /tmp/alg-build/highs/build -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF \
      && cmake --build /tmp/alg-build/highs/build --target highs_bin -j"$(nproc)" \
      && install -m 0755 /tmp/alg-build/highs/build/bin/highs /usr/local/bin/highs; \
    # Build SCIP MIP/MINLP solver (with SoPlex / PaPILO disabled if external deps absent, using HiGHS or built-in LP)
    git clone --depth 1 --branch "${SCIP_VERSION}" https://github.com/scipopt/scip.git /tmp/alg-build/scip \
      && cmake -S /tmp/alg-build/scip -B /tmp/alg-build/scip/build -G Ninja -DCMAKE_BUILD_TYPE=Release -DLPS=none -DTPI=none -DZIMPL=OFF -DPAPILO=OFF -DUG=OFF -DGMP=ON -DBUILD_TESTING=OFF \
      && cmake --build /tmp/alg-build/scip/build --target scip -j"$(nproc)" \
      && install -m 0755 /tmp/alg-build/scip/build/bin/scip /usr/local/bin/scip; \
    rm -rf /tmp/alg-build; \
    chown -R agent:agent /cache/cargo /cache/criterion

# Pre-configure cargo registry cache layout so criterion benchmarks resolve through /cache/cargo.
RUN printf '[net]\nretry = 3\n[profile.bench]\ndebug = true\n' > /cache/cargo/config.toml \
    && chown agent:agent /cache/cargo/config.toml

USER agent
