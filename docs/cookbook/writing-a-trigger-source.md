# Writing a trigger source

English | [中文](writing-a-trigger-source.zh.md)

A trigger source turns an external occurrence into a `TriggerEvent` for [duty admission](../subsystems/duty.md). The four adapters in `packages/experimental/duty/src/sources` are the reference implementations.

## Choose the seam

| Occurrence | Seam | Example |
|---|---|---|
| Timer owned by the source | `TriggerSource` registered with `ctx.duties.registerSource` | `createDutyHeartbeatSource` |
| Host event | `TriggerSource` that subscribes in `start` and returns the unsubscribe disposer | `createDutySpaceEventSource` |
| Durable recurring timing | Host recurring dispatch owner that calls `ctx.duties.deliver` | `registerDutySchedules` |
| Authenticated provider delivery | Trusted webhook rule that calls `ctx.duties.deliver` | `createDutyWebhookRule` |

## Event rules

- Set `trust` from who authorized the data: `internal` for Host-written data, `verified` only when Host configuration says so, otherwise `untrusted`.
- Make `dedupeKey` stable across redelivery of the same occurrence, so admission drops the duplicate.
- Add `targets` only when the occurrence names residents, such as a mention; admission otherwise routes by the duties' trigger specs.
- Use `topicHint` for the thread topic key.
- Build payloads in code from Host records. Never put provider text where a resident would read it as an instruction.

## Test it

Pass a fake clock (`createFakeClock` from `@moonweaveai/dsh-agent-loop-testkit`) and an injected `random`, advance the clock, and assert the emitted events and the stop disposer. Assert that stopping clears every timer and subscription. Use recorded provider payloads for webhook adapters.
