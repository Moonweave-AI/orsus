# Writing a trigger source

English | [中文](writing-a-trigger-source.zh.md)

A trigger source turns an external occurrence into a `TriggerEvent` for [duty admission](../subsystems/duty.md). The four adapters in `packages/experimental/duty/src/sources` (heartbeat, schedule, webhook, and space-event) are the reference implementations.

## Choose the seam

| Occurrence | Seam | Example |
|---|---|---|
| Timer owned by the source | `TriggerSource` registered with `ctx.duties.registerSource` | `createDutyHeartbeatSource` |
| Durable cron or fixed-rate timing | Host `scheduleDispatch` owner that calls `ctx.duties.deliver` | `registerDutySchedules` |
| Host event | `TriggerSource` that subscribes in `start` and returns the unsubscribe disposer | `createDutySpaceEventSource` |
| Authenticated provider delivery | Trusted webhook rule that calls `ctx.duties.deliver` | `createDutyWebhookRule` |

## Configure duty schedules

1. Mount the duty plugin alongside its documented Host prerequisites. It owns the schedule registration and mounts the Host dispatch provider when needed.
2. Give each duty trigger exactly one of `cron` or `everyMinutes`, and optional `jitterMinutes` (default 0). Cron uses `timeZone` (default UTC). Minutes must be integers; the interval must be positive and jitter nonnegative.
3. Provision, amend, or archive residents through `ctx.residents`; the duty plugin refreshes schedules through its change subscription. Invalid startup config rejects loading; an invalid amendment disarms dispatch and logs an error until corrected.
4. Verify restart catch-up and delivery failures using the schedule tests in the duty package. A failed delivery retains a pending occurrence and durable failure metadata and reports a warning; inspect admission before refreshing or restarting. Verify that quiet hours preserve the nominal occurrence and durable wake time across restart without Duty retry timers. For custom adapters, pass `{ deferredRedelivery: 'caller' }` to admission, return `{ retryAt: decision.until.toISOString() }` on deferral, and await Session flush on activated or coalesced outcomes before settling the cursor.

## Event rules

- Set `kind` to the true source, because admission assigns `trust` from it and a producer's claim can only lower it: `untrusted` for webhook, feed, channel, and page content; `internal` for heartbeat, schedule, and space-event; `verified` only for owner-authored items with an authenticated `principal`.
- Make `dedupeKey` stable across redelivery of the same occurrence, so admission drops the duplicate.
- Add `targets` only when the occurrence names residents, such as a mention; admission otherwise routes by the duties' trigger specs.
- Use `topicHint` for the thread topic key.
- Build payloads in code from Host records. Never put provider text where a resident would read it as an instruction.

## Test it

Pass a fake clock (`createFakeClock` from `@moonweaveai/dsh-agent-loop-testkit`) and an injected `random`, advance the clock, and assert the emitted events and the stop disposer. Assert that stopping clears every timer and subscription. Use recorded provider payloads for webhook adapters.
