---
description: "Clock port for time-driven code and IANA time-zone validation for maintainers accepting a caller-reported zone at a wire boundary."
kind: "package-library"
---

# dsh-util-time

English | [中文](README.zh.md)

## Summary

Zero-dependency time vocabulary with two parts. The `Clock` port lets time-driven code read the current instant and schedule timers through one injected option, so tests pass a deterministic clock instead of patching globals; `systemClock` is the platform implementation. The zone vocabulary serves the wire boundaries that accept a caller's time zone. `canonicalClientTimeZone` admits `UTC` or an IANA `Area/Location` name and answers the platform-canonical spelling of it, so an alias never reaches a durable record: a zone identity is stored on messages and re-derived later by another process, where an alias would not compare equal. Zone validation canonicalizes only and owns no failure vocabulary, because each boundary throws its own domain code. The library formats no time.

## Table of Contents

- [Use this package](#use-this-package)
- [API](#api)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

It is a **library, not a service or plugin**: no `ctx`, registers nothing, holds no state.

### Accept a clock

A consumer that reads time or schedules timers takes `clock: Clock` as an option, defaulting to `systemClock`, and never calls `Date.now()` or the global timers. Tests pass `createFakeClock` from `dsh-agent-loop-testkit`, which implements the same interface and the same rules.

```ts
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'

function scheduleIdleClose(close: () => void, { clock = systemClock }: { clock?: Clock } = {}) {
  return clock.setTimeout(close, 120 * 60_000)
}
```

Every clock treats a delay below 1 ms or not a number as 1 ms and truncates a fraction. A delay above `MAX_CLOCK_DELAY_MS` (2147483647 ms, which Node would collapse to 1 ms), including `Infinity`, throws `ClockError` with code `invalid-duration` and schedules nothing. Handles are opaque and distinct; `clearTimeout` and `clearInterval` ignore unknown or fired handles. A clock never catches a callback's failure, so a callback handles its own errors: a throw or rejection under `systemClock` is the process's uncaught error.

### Validate a zone

Call it at the boundary that receives the zone, before the value reaches anything durable. An unusable name answers `undefined`, and the caller raises its own refusal — `session/invalid-time-zone` for the Session prompt, `subagent/invalid-time-zone` for a subagent continuation.

-----

<a id="api"></a>
## API

```ts
import { canonicalClientTimeZone, systemClock } from '@moonweaveai/dsh-util-time'
```

| Export | Role |
|---|---|
| `Clock` | Interface: `now()`, `setTimeout`, `clearTimeout`, `setInterval`, `clearInterval`. |
| `systemClock` | `Clock` over `Date` and the global timers, read on every call. |
| `TimerHandle`, `ClockCallback` | Opaque handle type and the callback type of a `Clock`. |
| `MAX_CLOCK_DELAY_MS` | Largest timer delay, 2147483647 ms. |
| `ClockError`, `ClockErrorCode` | Typed failure with code `invalid-duration` for a delay above the maximum. |
| `normalizeTimerDelay(delayMs)` | The delay rules every `Clock` shares, for implementations. |
| `canonicalClientTimeZone(value)` | Canonical `UTC` or IANA `Area/Location` name for an accepted zone, `undefined` for a blank, padded, abbreviated, single-segment, or platform-unsupported one. |

<a id="model-experience"></a>
## Model Experience

The clock has no model-visible effect of its own. The zone vocabulary affects the model indirectly, through the consumer that records a canonical zone on a durable message, from which `dsh-time-context` renders the turn's model-visible zone instruction and timestamp.

#### KV Cache effect

None of its own. The consumer that injects a zone-derived line into a request owns that request's cache behavior.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Alias resolution follows the runtime's ICU data** — which name an alias group canonicalizes to is the platform's answer, so two processes on different Node builds can disagree about it.
- **Validation only for zones** — no formatting, offset arithmetic, DST reasoning, or instant conversion; consumers needing those use `Intl` directly.
- **`systemClock` is not unref'd** — a pending timer keeps the process alive, as the global timers do; a consumer that must not hold the process open closes its timers on teardown.
- **No `performance.now()` source** — the clock reads wall time through `now()`; monotonic duration measurement is outside the port.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
