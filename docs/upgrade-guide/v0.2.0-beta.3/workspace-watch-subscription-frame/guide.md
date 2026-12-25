---
kind: upgrade-guide
description: "The `workspace.watch` Remote stream now starts with a subscription confirmation whose `seq` is 0."
---

# `workspace.watch` starts with a subscription confirmation

English | [中文](guide.zh.md)

## Change

The `watch` stream of the `workspace` Remote namespace ([workspace-domain](../../../../packages/experimental/workspace-domain/README.md#remote)) previously emitted only change batches, numbered from 1 within each subscription and `epoch`. It now emits one frame `{ spaceId, epoch: '', seq: 0, patches: [] }` first, after the Host has subscribed to the Space's changes. A change committed after that frame reaches the stream, so a query made after it misses no change.

This affects code that reads `workspace.watch` directly and treats a first frame other than `seq: 1`, or an empty `epoch`, as missed changes. The [client workspace store](../../../../packages/experimental/client-workspace-store/README.md) of this release loads its kinds when the confirmation arrives. A store from an earlier release, such as a browser tab opened before the Host was upgraded, reloads once more when its stream reopens and then converges.

## Migration

1. Find code that iterates the `workspace` Remote's `watch` stream outside `@moonweaveai/orsus-experimental-client-workspace-store`.
2. Treat a frame with `seq: 0` as the subscription confirmation: run the initial `workspace.query` after it, and do not count it as a change batch or a gap.
3. Expect the first change batch after the confirmation to have `seq: 1` in its `epoch`; a gap or a new `epoch` still means missed changes.
4. Reload the page or restart clients that load the workspace store, so they use this release's store.
5. To confirm, open a stream, check that the first frame has `seq: 0` and no patches, make a change, and check that the next frame has `seq: 1`.
