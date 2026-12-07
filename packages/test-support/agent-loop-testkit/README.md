---
description: "Prerequisite mounting, production AgentLoop drivers, Inbox stubs, a fake clock, a fake trigger source, and an in-memory storage domain for agent-loop and resident-agent tests."
kind: "package-library"
---

# @moonweaveai/cantilune-agent-loop-testkit

English | [中文](README.zh.md)

## Summary

Use `dsh-agent-loop-testkit` to give AgentLoop tests the standard prerequisites and a production loop driver without repeating setup. The harness creates real Agents and exposes Inbox input claiming for tests of durable events, recovery, notifications, and claim behavior. For consumer tests that need only queue editing, choose the process-local Inbox stub; choose the fail-fast Inbox when pending input must never be touched. Tests of time-driven and storage-backed behavior also get a fake clock, a fake trigger source, and an in-memory storage domain. Tests still own adapters, optional plugins, load order, and context disposal, and the package adds no model-visible behavior.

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

Consumer-only tests with structural Agent stubs can use `provideWorkingDirectoryFixture(ctx, defaultDirectory?)`. It supplies directory values without validating paths, changing directories, or recording events. Tests of directory behavior use `mountAgentLoopTestDependencies(ctx, { workingDirectory: true })` and real temporary directories.

This package gives an AgentLoop test a working service topology and keeps the choice between production Inbox behavior and a structural stub explicit.

### Drive a production Agent

Use `mountAgentLoopTestHarness()` when the test covers durable Inbox events, projection recovery or validation, live Inbox notifications, or loop-driver claims. Mount any load-order-sensitive consumers after the prerequisites and before creating the Agent. The context owns the loop and every Agent returned by the harness.

```ts
import { Context } from '@moonweaveai/cordis'
import { SessionId, type UserMessage } from '@moonweaveai/cantilune-session'
import {
  mountAgentLoopTestDependencies,
  mountAgentLoopTestHarness,
} from '@moonweaveai/cantilune-agent-loop-testkit'

const ctx = new Context()

await mountAgentLoopTestDependencies(ctx)
// Register the test adapter and any load-order-sensitive plugins here.
const harness = await mountAgentLoopTestHarness(ctx)
const agent = await harness.create(SessionId('test-agent'))
declare const message: UserMessage

agent.inbox.append('next-turn', message)
const admitted = harness.claim(agent, 'next-turn', 1)
```

The dependency helper forwards system-prompt and tool-registry configuration through `options` and provides no test defaults beyond those services' own defaults. A plugin-load failure rejects the helper call; services activated earlier in the sequence remain context-owned and unwind when the context is disposed.

### Build a structural Agent stub

Use `createInboxStub()` when the test subject needs mutable pending lists but does not exercise durability, projection validation, live Inbox notifications, or the driver's claim policy. The stub implements the public queue operations with two process-local arrays and never writes to a Session. Use `unsupportedInbox()` when the test subject must not touch pending input; every mutation throws at the first unexpected dependency.

```ts
import { createInboxStub } from '@moonweaveai/cantilune-agent-loop-testkit'

const agent = {
  // ...
  inbox: createInboxStub(),
}
```

### Fake the clock

`createFakeClock(start)` returns a clock whose time moves only when the test calls `advance(ms)` or `runUntilIdle()`. Code under test schedules through the clock's `setTimeout` and `setInterval`; timers fire in due-time order, creation order breaks ties, and each callback sees `now()` at its own due instant. The fake implements the `Clock` port of `@moonweaveai/cantilune-util-time`, whose `systemClock` is the platform implementation. Code under test accepts a `clock: Clock` option, defaulting to `systemClock`, and calls its methods instead of the global timers; the test passes the fake. The clock patches no globals.

```ts
import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'

const clock = createFakeClock(new Date('2026-11-08T09:00:00Z'))
clock.setTimeout(() => { /* idle close */ }, 120 * 60_000)

await clock.advance(120 * 60_000)
```

A returned promise is awaited before the next timer fires, so asynchronous callbacks settle in order. A failing callback rejects `advance` with that failure and leaves later timers pending. `advanceTo(date)` moves to an absolute instant. `advance`, `advanceTo`, and `runUntilIdle` share one firing budget per call (`idleLimit`, default 10 000), so an interval that is never cleared rejects with `idle-limit` instead of looping; clear intervals first. A timer delay above 2147483647 ms, which Node would collapse to 1 ms, is rejected with `ClockError` (`invalid-duration`) exactly as `systemClock` rejects it; an Invalid Date start or target is rejected with a `FakeClockError`. Starting a second `advance`, `advanceTo`, or `runUntilIdle` before the previous call was awaited, or from inside a timer callback, rejects with `reentrant`. Timer handles are opaque objects that are only passed back to `clearTimeout` and `clearInterval`.

### Emit trigger events by hand

`createFakeTriggerSource(kind)` implements the `TriggerSource` record of the resident Note: `start(emit)` returns a stop function, and `emit(event)` delivers an event to every started subscription. `event(overrides)` builds a complete event with deterministic ids and the clock's time. Emitting before the source starts, or emitting an event of another kind, throws a `FakeTriggerSourceError`.

```ts
import { createFakeClock, createFakeTriggerSource } from '@moonweaveai/cantilune-agent-loop-testkit'

const clock = createFakeClock(new Date('2026-11-08T09:00:00Z'))
const source = createFakeTriggerSource('webhook', { clock })
const stop = source.start(event => { /* the duty service's emit */ })

source.emit(source.event({ trust: 'untrusted', dedupeKey: 'order-17' }))
stop()
```

### Use storage without a disk

`mountMemoryStorageDomain(ctx, { media })` mounts the production storage hub and domain form over an in-memory backend, so `ctx.storageDomain.open(spec)` validates records and emits changes as it does over SQLite. Reuse one `MemoryStorageMedia` across contexts to simulate a Host restart, read durable records with `media.records(domain, table)`, and call `media.failNextWrites(count, error?)` to make the next writes reject with an error of your choice, for example a `StorageError` of code `commit-uncertain`, before they touch the medium. Call `media.releaseAll()` to simulate a crash: open units reject with `closed` and a new mount over the same media can reopen the stored records.

```ts
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'
import { z } from 'zod'

const spec = defineDomain({
  name: 'demo',
  version: 1,
  tables: { items: domainTable<string, string>(z.string()) },
})
const media = new MemoryStorageMedia()
const firstHost = new Context()
await mountMemoryStorageDomain(firstHost, { media })
const firstDomain = await firstHost.storageDomain.open(spec)
try {
  await firstDomain.table('items').put('item-1', 'saved')
} finally {
  await firstDomain.close()
  await firstHost.fiber.dispose()
}

const nextHost = new Context()
await mountMemoryStorageDomain(nextHost, { media })
const nextDomain = await nextHost.storageDomain.open(spec)
try {
  const item = nextDomain.table('items').get('item-1') // 'saved'
} finally {
  await nextDomain.close()
  await nextHost.fiber.dispose()
}
```

### Script triage and extraction responses

Tests that need fixed model outputs pair this package with `dsh-llm-mock-server`, whose named response scripts return structured triage, summary, and extraction outputs selected by the `x-dsh-test-script` request header. The mock server's README shows how a test route adds that header through `resolveAuth`.

### When to use it

Use the dependency and loop helpers for tests whose subject is production loop or durable Inbox behavior. Use the structural stub for consumer-domain tests that only need queue editing. Mount dependencies directly when a test probes service injection failures or partial topologies, because the helper hides exactly the wiring those tests must control.

### What can go wrong

The harness mounts no LLM adapter. Register an adapter before sending work that would start a model request. Dispose the owning context after every test so Agents reach quiescence and their scoped registrations unwind.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design of the test utilities; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design

`mountAgentLoopTestDependencies` mounts six service plugins in a fixed dependency order — LLM, session, session-projection registry, system-prompt registry, tool registry, then agent registry — and stops before `AgentLoop`, so the caller controls loop load order. [`src/fake-clock.ts`](src/fake-clock.ts), [`src/fake-trigger-source.ts`](src/fake-trigger-source.ts), and [`src/memory-storage.ts`](src/memory-storage.ts) hold the fixtures that need no AgentLoop; the clock keeps its own timer queue behind the shared `Clock` interface, and the storage backend keeps records as JSON text so values a durable medium would reject fail here too. `mountAgentLoopTestHarness` mounts the public production plugin, creates Agents through its service, and exposes the production driver's claim operation without exporting the loop's concrete Inbox class or projection definition. [`src/inbox.ts`](src/inbox.ts) contains only the process-local mutable stub and the fail-fast unsupported placeholder; it owns no projection or durable event implementation. The mounting and driver implementation lives in [`src/index.ts`](src/index.ts).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level behavior is not enough. They move from the loop to the services the helper mounts and the tests that use it.

- [Agent loop package](../../core/agent-loop/README.md) — the concrete loop this helper mounts for production behavior.
- [Session package](../../core/session/README.md) — the durable event log used by production Inbox behavior.
- [LLM package](../../llm/llm/README.md) — the LLM runtime and adapter interface the helper prepares.
- [Testing policy](../../../docs/testing.md) — the coverage tiers these tests serve.
- [Test-support group map](../README.md) — sibling harnesses and support packages.

-----

<a id="model-experience"></a>
## Model Experience

None, as these test-only utilities neither assemble nor modify model requests.

#### KV Cache effect

None; the package itself sends no provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what the utilities do not share. They are current package constraints, not a task backlog.

- **Only the mandatory prerequisite spine is shared** — adapters, optional plugins, scenario-specific load order, and context teardown remain caller-owned.
- **The production harness has no adapter default** — tests that start the loop must register the route they exercise.
- **The mutable Inbox stub is process-local only** — use a harness-created Agent whenever durable events, projection recovery or validation, live notifications, or claim policy matter.
- **The fake clock reaches only code that accepts a clock** — a consumer takes a `clock: Clock` option from `dsh-util-time`; global timers and `Date.now()` are not patched. Unlike `systemClock`, the fake awaits an asynchronous callback and rejects `advance` with its failure.
- **The trigger types are structural copies** — `TriggerEvent`, `TriggerSource`, and `ResidentId` mirror the resident Note until the `duty` and `resident` packages own them; `duty` asserts `createFakeTriggerSource('x') satisfies TriggerSource` in its own tests.
- **The memory backend omits `migrate`** — a domain whose version changed rejects with `migration-unsupported`; test migrations against a real backend.
- **The unsupported Inbox accepts no mutations** — use the mutable stub or a harness-created Agent whenever pending input is part of the test subject.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
