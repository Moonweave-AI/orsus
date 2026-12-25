---
description: "OpenTelemetry GenAI spans for model calls, tool calls, and agent steps, and environment CPU, memory, disk, and egress metrics, exported through the shared OTLP channels; off by default."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-otel-genai

English | [中文](README.zh.md)

## Summary

Turns the Session event log into OpenTelemetry GenAI spans (agent turn, agent step, model call, tool call) and reads the environment service for CPU, memory, disk, and egress-decision metrics, then exports both over the span and metric channels of [`ctx.otel`](../../telemetry/otel/README.md). It is off by default, adds no model-visible text, and never puts prompt, completion, or tool argument or result text in a span or metric unless `captureContent` is set; credentials and Host paths are removed even then.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Mount this plugin when an operator wants model latency, token use, tool outcomes, and environment resource use in an OpenTelemetry collector. Mount [`@moonweaveai/orsus-otel`](../../telemetry/otel/README.md) and the Session store first; mount the environment service (and, for egress counts, the egress service) when `metricsUrl` is set.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-otel-genai'
  config:
    enabled: true
    tracesUrl: https://collector.example.com/v1/traces
    metricsUrl: https://collector.example.com/v1/metrics
    headers:
      authorization: Bearer <collector token>
```

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `false` | Master switch. When `false` the plugin allocates no reporter, timer, or listener and reads no URL. |
| `tracesUrl` | none | Full OTLP traces endpoint. Spans are exported only when set. |
| `metricsUrl` | none | Full OTLP metrics endpoint. Environment metrics are exported only when set. |
| `headers` | `{}` | Explicit headers for both endpoints; ambient credentials are not inherited. |
| `timeoutMillis` | `10000` | Milliseconds one export request may take. |
| `captureContent` | `false` | Attach prompt, completion, and tool argument or result text to spans after scrubbing. Needs `tracesUrl`. |
| `maxContentChars` | `4096` | Characters kept of each captured text value. |
| `shutdownTimeoutMillis` | `5000` | Milliseconds teardown waits for the final metric collection and both channel drains; on expiry it warns and abandons the rest. |
| `processor.maxQueueSize`, `processor.maxExportBatchSize`, `processor.scheduledDelayMillis` | `2048`, `512`, `5000` | Span batching; the batch size must not exceed the queue size. |
| `metrics.intervalSeconds` | `60` | Seconds between collections of every running environment. |

Unknown keys, `enabled` without a URL, a URL that is not `http(s)`, `captureContent` without `tracesUrl`, and a batch size above the queue size fail at load before anything registers.

### Spans

The spans follow the OpenTelemetry GenAI semantic conventions, version `1.37.0` (`GENAI_SEMCONV_VERSION`), which are in Development status upstream. Span times are the Session event times, so a replayed log gives the same spans.

| Span | Name | Source events | Main attributes |
|---|---|---|---|
| Agent turn | `invoke_agent <preset>` | `turn/start` to `turn/end` | `gen_ai.operation.name`, `gen_ai.conversation.id`, `gen_ai.agent.name`, `orsus.turn.number`, `orsus.turn.end_reason` |
| Agent step | `orsus.agent.step` | `step/start` to `step/end` | `orsus.turn.number`, `orsus.step.number` |
| Model call | `chat <model>` | `step/start` to `assistant/message` | `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.response.finish_reasons`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens` |
| Tool call | `execute_tool <name>` | `tool/call` to `tool/result` | `gen_ai.tool.name`, `gen_ai.tool.call.id`, `gen_ai.tool.type`, `orsus.tool.effect_kind`, `error.type` |

`<name>` is the tool name only when it is registered in `ctx.tools`; a call to any other name is exported as `unknown_tool`, so model-emitted text never becomes a span name or attribute. `gen_ai.usage.input_tokens` counts uncached, cache-read, and cache-write input tokens together. A span that ends with an error has status `ERROR` and a low-cardinality `error.type` (the tool's failure code, `model_call_failed`, `turn_error`, or `session_closed`); the free-text failure reason is never exported.

### Metrics

All metrics are exported with delta temporality, so an environment that stops or is destroyed stops reporting.

| Metric | Unit | Source |
|---|---|---|
| `orsus.environment.cpu.time` | `s` | `ctx.environments.stats()` of each running environment |
| `orsus.environment.memory.usage` | `By` | same |
| `orsus.environment.disk.usage` | `By` | same, when the provider can measure it |
| `orsus.environment.egress.decisions` | `{decision}` | `egress/audit` events, by `orsus.egress.decision`, `orsus.egress.component`, and `orsus.egress.posture` |

Attributes are the environment id, the owner kind, and the provider kind. Owner ids, images, egress targets, and Host paths are never attributes.

### Content capture

With `captureContent: true` the spans gain `gen_ai.input.messages` (the user text and the `tool_call_response` parts, by call id, since the previous model response), `gen_ai.output.messages` (assistant text and tool calls; reasoning blocks are not exported), `gen_ai.tool.call.arguments`, and `gen_ai.tool.call.result`. Every value passes through `scrubCaptured` first: bearer tokens, API-key shapes, JWTs, private-key blocks, URL credentials, secret-named assignments, and absolute Host paths (including non-ASCII segments and `file://` URLs) are replaced, and the text is cut at `maxContentChars` without splitting a surrogate pair. Images and files are never exported.

<a id="understand-the-implementation"></a>
## Understand the implementation

`GenAiSpanRecorder` (`src/spans.ts`) folds `session/event` into one open span tree per session and ends open spans at the time of the session's latest event when the session is disposed or the plugin stops. `observeEnvironments` and `createEgressDecisionCounter` (`src/environment-metrics.ts`) create the instruments: the observable instruments run when the plugin's clock timer collects, and the counter increments from `egress/audit` independent of the environment service. `src/scrub.ts` holds the pattern lists. `src/index.ts` validates `Config`, builds the reporters through `ctx.otel.createTraceReporter` and `ctx.otel.createMetricReporter`, owns the collection timer (`createOtelGenAiPlugin({ clock })` takes a fake clock in tests), and drains both channels on teardown. The plugin reads no Session data beyond appended events, so it adds no persisted type and no Session event.

<a id="further-exploration"></a>
## Further Exploration

- [OTel subsystem](../../../docs/subsystems/otel.md): channel ownership and the span and metric channels.
- [`@moonweaveai/orsus-otel`](../../telemetry/otel/README.md): the exporters and reporters this plugin uses.
- [Environment package](../environment/README.md): `ctx.environments.stats()` and the metering interval.

<a id="model-experience"></a>
## Model Experience

### OpenTelemetry GenAI export

#### What the model sees

Nothing. The plugin registers no tool, prompt text, or `SessionEventMap` event; it only reads appended events.

#### Token effect

Zero direct token effect.

#### KV Cache effect

This package appends or modifies no model-visible messages, so an existing prompt prefix stays reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Egress is a decision count, not bytes.** The egress service records allow and deny decisions but no transferred bytes, so `orsus.environment.egress.decisions` is the only egress metric.
- **Convention version is pinned.** The GenAI conventions are in Development upstream; attribute names follow `1.37.0` and may need a revision when the conventions change.
- **Capture is pattern-based.** A credential without a recognizable prefix or field name, or a path written without a leading separator or `file://`, can reach a span when `captureContent` is on; leave it off for sessions that handle unusual secrets.
- **Tool names use the global registry view.** A tool registered only for one agent scope is exported as `unknown_tool`.
- **Open spans are lost on a crash.** A span is exported only when it ends; a Host that stops without teardown drops the spans still open.
- **No Session history replay.** Only events appended while the plugin is mounted are traced; restored history is not exported.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Span fixtures live in `tests/fixtures/*.expected.json`; change them only with the recorder. Tests replace the exporters with in-memory ones and drive collection with a fake clock.

</details>
