---
name: trace-incident-analysis
description: Diagnose distributed-systems incidents from OpenTelemetry OTLP JSON trace exports by isolating latency anomalies, error cascades, retry storms, and root-cause failing spans. Load when investigating timeouts, elevated 5xx rates, cascading failures, or tail-latency spikes.
---

# Incident analysis from OpenTelemetry traces

Turn raw OTLP JSON trace exports into a falsifiable root-cause report backed by span ids and timing evidence.

## Workflow

1. **Collect the trace export.** Obtain the OTLP/JSON export (from `otelcol-contrib` file exporter, Jaeger/Tempo OTLP export, or captured test fixture).
2. **Run automated triage.** Call `systems_analyze_traces` with the OTLP JSON payload. Set `recordEvidence: true` when an evidence ledger is mounted and findings must be recorded as claims.
3. **Separate symptoms from root causes:**
   - **Root-cause failing spans:** Focus on leaf error spans (failing spans with no failing child spans) ranked by downstream blast radius rather than top-level gateway 500s.
   - **Error cascades:** Follow `propagationPath` from the failing leaf up through callers to confirm whether timeouts, missing circuit breakers, or unhandled exceptions amplified the fault.
   - **Retry storms:** Inspect repeated sibling calls to the same `(service, operation)` inside a tight window; check whether backoff, jitter, and retry budgets are missing or misconfigured.
   - **Latency anomalies:** Compare span duration against the per-operation baseline (`p50`) and check self-time vs child wait time so you do not blame an orchestration span for a slow downstream dependency.
4. **Visualize when helpful.** Render the critical path or failure cascade with `render` and verify readability with `look`.

## Report format

- **Primary root cause:** service, operation, `traceId`, `spanId`, error message, and blast radius.
- **Amplifiers:** detected cascades, retry storms (attempt count, error count, window ms), and latency outliers.
- **Remediation:** concrete code, timeout, retry-budget, or infrastructure changes, distinguishing immediate mitigation from permanent fixes.
- **Safety boundary:** Any production remediation involving `kubectl apply`, `helm upgrade`, `tofu apply`, `terraform apply`, or `git push` requires human approval (`deploy` / `publish`).
