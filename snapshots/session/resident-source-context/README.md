# Resident source context

English | [中文](README.zh.md)

The shipped Headless profile starts the Host. The fixture mounts real Resident and SQLite services, uses an isolated deterministic memory model port, and registers the stock memory tool in an ordinary Resident preset. The first work turn provides native source evidence. The second turn observes the actual reader request and checks the corresponding committed memory section. Its recall tool result resolves back to the persisted reader receipt and to original text intervals. Point-in-time and scope checks use the same store.

Normal operation derives the Headless and Resident model streams from the two writer-generated Session files.

```sh
pnpm exec vitest run --config vitest.snapshot.config.ts snapshots/session/headless.snapshot.ts -t 'resident-source-context'
```

To capture the initial writer output in a directory with no Session generation or expected sidecar, use the keyless authored stream and refresh. The bootstrap ignores all other scenarios and refuses existing golden output.

```sh
ORSUS_HEADLESS_SOURCE_BOOTSTRAP=1 ORSUS_SNAPSHOT=refresh pnpm exec vitest run --config vitest.snapshot.config.ts snapshots/session/headless.snapshot.ts -t 'resident-source-context'
```

The isolated fixture fixes its date clock for stable evidence timestamps. Raw output must pass receipt and source comparisons before replay normalizes issued identifiers and retrieval elapsed time. The checks retain the rendered text and digest, source characters and offsets, source roles, dates, scopes, and tool outcome.
