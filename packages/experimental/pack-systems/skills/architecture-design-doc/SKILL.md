---
name: architecture-design-doc
description: Write a software or distributed systems architecture design document with rendered diagrams (`render`), explicit failure modes, SLOs, and visual verification (`look`). Load when designing a service, protocol, data pipeline, or infrastructure topology.
---

# Architecture design document with diagrams

Produce a concrete, reviewable architecture document backed by rendered diagrams rather than ASCII art alone.

## Structure

1. **Context and non-goals.** State the workload, scale assumptions (requests per second, payload sizes, state growth), operational constraints, and explicit non-goals.
2. **System topology.** Render a component and trust-boundary diagram with `render` (`mermaid`, `d2`, or `graphviz` format) showing ingress, control plane, data plane, storage, and external dependencies.
3. **Request and failure flows.** Render at least one sequence or state diagram covering the primary write path and a degraded path (timeout, partial partition, retry budget exhaustion, or failover).
4. **Data model and consistency.** Document schemas, partitioning keys, replication lag, idempotency tokens, and schema-migration compatibility.
5. **SLOs, observability, and capacity.** Define latency percentiles, availability targets, OpenTelemetry span boundaries, key metrics, and Grafana dashboard panels.
6. **Rollout, rollback, and security.** Specify staged rollout gates, rollback invariants, IAM least-privilege boundaries, and encryption in transit and at rest.

## Visual verification

- Render every diagram with `render` to PNG or SVG inside the environment.
- Inspect every rendered image with `look` to catch overlapping labels, clipped nodes, unreadable contrast, or broken edges before finalizing the document.
- Link every quantitative claim (throughput, latency budget, storage estimate) to its calculation or measurement artifact.

## Safety boundary

- Drafting, diagramming, and simulating capacity are routine.
- Never apply infrastructure changes (`terraform apply`, `tofu apply`, `kubectl apply`, `helm upgrade`) or push to shared repositories (`git push`) as part of writing a design document without explicit human approval.
