# syntax=docker/dockerfile:1.7
# Image layer of the systems pack: system tools only. Language stacks come from pixi.toml
# over the shared /cache volume. PARENT_IMAGE is the digest-pinned env-core or env-gui reference from the catalog.
# Kind clusters run inside the environment alongside the local OpenTelemetry Collector and Grafana binaries.
ARG PARENT_IMAGE
FROM ${PARENT_IMAGE}

ARG TARGETARCH
ARG OPENTOFU_VERSION=1.9.0
ARG KUBECTL_VERSION=1.32.2
ARG KIND_VERSION=0.27.0
ARG HELM_VERSION=3.17.1
ARG OTELCOL_VERSION=0.120.0
ARG GRAFANA_VERSION=11.5.2

USER root
ENV DEBIAN_FRONTEND=noninteractive

# Install system prerequisites and pinned systems-engineering CLI binaries in one layer,
# then clear apt caches and temporary downloads.
RUN set -eu; \
    arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      ca-certificates conntrack curl gnupg gzip iproute2 iptables jq socat tar unzip; \
    tmp="$(mktemp -d)"; \
    trap 'rm -rf "$tmp"' EXIT; \
    \
    # OpenTofu (Terraform-compatible IaC CLI)
    curl -fsSL "https://github.com/opentofu/opentofu/releases/download/v${OPENTOFU_VERSION}/tofu_${OPENTOFU_VERSION}_linux_${arch}.tar.gz" \
      -o "${tmp}/tofu.tar.gz"; \
    tar -xzf "${tmp}/tofu.tar.gz" -C "${tmp}" tofu; \
    install -m 0755 "${tmp}/tofu" /usr/local/bin/tofu; \
    ln -sf /usr/local/bin/tofu /usr/local/bin/terraform; \
    \
    # kubectl
    curl -fsSL "https://dl.k8s.io/release/v${KUBECTL_VERSION}/bin/linux/${arch}/kubectl" \
      -o /usr/local/bin/kubectl; \
    chmod 0755 /usr/local/bin/kubectl; \
    \
    # kind (local Kubernetes clusters inside the environment)
    curl -fsSL "https://kind.sigs.k8s.io/dl/v${KIND_VERSION}/kind-linux-${arch}" \
      -o /usr/local/bin/kind; \
    chmod 0755 /usr/local/bin/kind; \
    \
    # Helm
    curl -fsSL "https://get.helm.sh/helm-v${HELM_VERSION}-linux-${arch}.tar.gz" \
      -o "${tmp}/helm.tar.gz"; \
    tar -xzf "${tmp}/helm.tar.gz" -C "${tmp}" "linux-${arch}/helm"; \
    install -m 0755 "${tmp}/linux-${arch}/helm" /usr/local/bin/helm; \
    \
    # OpenTelemetry Collector Contrib
    curl -fsSL "https://github.com/open-telemetry/opentelemetry-collector-releases/releases/download/v${OTELCOL_VERSION}/otelcol-contrib_${OTELCOL_VERSION}_linux_${arch}.tar.gz" \
      -o "${tmp}/otelcol.tar.gz"; \
    tar -xzf "${tmp}/otelcol.tar.gz" -C "${tmp}" otelcol-contrib; \
    install -m 0755 "${tmp}/otelcol-contrib" /usr/local/bin/otelcol-contrib; \
    \
    # Grafana OSS standalone binary distribution
    curl -fsSL "https://dl.grafana.com/oss/release/grafana-${GRAFANA_VERSION}.linux-${arch}.tar.gz" \
      -o "${tmp}/grafana.tar.gz"; \
    mkdir -p /opt/grafana; \
    tar -xzf "${tmp}/grafana.tar.gz" --strip-components=1 -C /opt/grafana; \
    ln -sf /opt/grafana/bin/grafana /usr/local/bin/grafana; \
    ln -sf /opt/grafana/bin/grafana-server /usr/local/bin/grafana-server; \
    chown -R agent:agent /opt/grafana; \
    \
    rm -rf /var/lib/apt/lists/* /var/log/apt /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache

USER agent
