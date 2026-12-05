---
name: kind-cluster-bringup
description: Bring up, verify, and tear down a local Kubernetes cluster using kind inside the isolated agent environment with Helm charts, OpenTelemetry Collector, and Grafana. Load when testing Kubernetes manifests, Helm releases, or local distributed-systems topologies.
---

# Local kind cluster bring-up

Run ephemeral Kubernetes clusters strictly inside the isolated environment to validate manifests, Helm charts, and observability pipelines before touching any shared cluster.

## Bring-up procedure

1. **Verify target context first.** Run `kubectl config current-context` and confirm you are targeting a local `kind-*` cluster inside the environment, never a production or staging cluster.
2. **Create the cluster.** Write an explicit `kind-config.yaml` pinning the node image and port mappings, then run `kind create cluster --name <cluster> --config kind-config.yaml --wait 120s`.
3. **Verify control-plane health.** Run `kubectl get nodes -o wide` and `kubectl get pods -A` until CoreDNS and control-plane pods are `Ready`.
4. **Dry-run before installing.** Render manifests with `helm template` and `kubectl diff` (or `--dry-run=client`) before applying workloads.
5. **Observability stack (optional).** Run `otelcol-contrib --config otelcol.yaml` and `grafana-server` inside the environment when exercising trace collection or dashboards locally.
6. **Run smoke tests and capture evidence.** Verify pod readiness, service endpoints, health probes, and exported OTLP traces. Record test outputs and logs.
7. **Clean up.** Tear down ephemeral clusters with `kind delete cluster --name <cluster>` once verification completes unless the user asked to keep the environment running.

## Safety boundary

- Read-only inspection (`kubectl get`, `kubectl describe`, `kubectl logs`, `helm template`, `helm list`) is routine.
- Mutating cluster deployments (`kubectl apply`, `kubectl delete`, `kubectl rollout`, `helm install`, `helm upgrade`) are classified as `deploy` and require explicit human approval; pushing container images or charts (`docker push`, `helm push`, `git push`) is classified as `publish`.
