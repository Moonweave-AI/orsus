---
description: "Browser entity cache of the workspace domain: loads kinds with query, follows the change stream, runs actions with undo, and gives containers selector sources."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-workspace-store

English | [中文](README.zh.md)

## Summary

The workspace store holds the entities of the signed-in member's workspace in the browser. Pages ask it for a kind such as `label`, read the list with its loading and error state, and run actions through it. The store keeps every loaded kind current from the Host change stream, so a change made in one surface reaches all of them. It is a Web Client plugin that provides `ctx.workspaceStore`.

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

Enable the plugin in a Web profile that mounts the workspace domain; the organization profile does. It has no configuration fields. It waits for `ctx.remote` and `ctx.uiSpaceMemberAccess`, and it starts when a member is signed in.

### Add an entity kind

A product area merges its kind into `WorkspaceKinds`, so every store method is typed for it.

```ts ignore-check
declare module '@moonweaveai/orsus-experimental-client-workspace-store/client' {
  interface WorkspaceKinds { goal: GoalEntity }
}
```

`GoalEntity` extends `EntityBase` (`id` and `rev`). The kind owner on the Host registers the same name with `workspaceDomain.registerKind`.

### Read from a container

A container registers a source in the `hooks` compartment of its inject factory, and the renderer binds it to a hook. Components receive plain props and never subscribe.

```ts ignore-check
ctx.inject(['workspaceStore'], (scope) => {
  const store = scope.workspaceStore
  void store.load('goal')
  scope.slots.register({ name: 'goals.page', inject: () => ({
    hooks: { goals: store.selectKind('goal'), open: store.selectList('goal', goal => !goal.archived) },
    act: (name, input) => store.act(name, input),
  }) }, GoalsPage)
})
```

- `getState`, `getVersion`, `subscribe`, `find(kind, id)`, and `all(kind)` read the cache like the design lab's store.
- `selectKind`, `selectEntity`, `selectList`, `select`, and `project` return sources whose snapshot keeps its reference until the selected value changes. `project(kind, fn)` projects each entity once per revision, for example an Inbox row with this member's read mark and snooze.
- `load(kind)` starts a kind once; `refetch(kind?)` reloads it. A kind view has `status` (`idle`, `loading`, `ready`, `error`), `refreshing`, `error`, `items`, and `byId`. After a failed reload the view keeps its items beside the error.
- `act(name, input, { force?, optimistic? })` runs an action and resolves after the changed entities are in the cache. The result is the lab's `Result`: `ok` with `value`, `id`, `patches`, and an `undo` handle; `pending` with the approval item; `in-use` with bindings; `refused`, `invalid`, or `forbidden` with an `I18nText` reason; or `unavailable` when the call did not reach a decision. `undo.undo()` runs `workspace.undo`; a second call returns the first outcome.
- `read(kind, id)` reads one entity from the Host without caching it, because lists omit large fields such as a doc's `body`. It resolves `ok` with the entity or `null`, or `error`.
- `activity(filter)` reads one page of the activity log. Rows are not cached.

Optimistic edits are off unless a call passes `optimistic`. Use them only for an action that cannot fail for a reason the member can see; a failed call removes them.

Pages read untyped Host values with `readPluginEntity` (a cached `plugin` entity) and `readDocumentPreview` (a `previewDocAsset` result); both drop fields of an unexpected type.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Role |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | Mounts the `workspace` Remote, follows the member lease, provides the store |
| [`src/client/store.ts`](src/client/store.ts) | Cache, loads, patch ordering, stream supervision, actions, undo |
| [`src/client/select.ts`](src/client/select.ts) | Derived sources with stable snapshots |
| [`src/client/types.ts`](src/client/types.ts) | Kind map, views, results, and the Remote port |

The store keeps the highest revision it has seen for each entity on the current stream; a new confirmation starts the count again, because a restarted Host numbers revisions from the beginning. A patch applies only when its revision is higher, and a removal leaves that revision behind, so a late older `put` cannot bring an entity back, while the re-created entity of an undo has a higher revision and is accepted. A `put` without an entity is fetched with `workspace.get`. Patches for a kind nobody requested are ignored.

The store loads every requested kind when the Host confirms the stream subscription, on initial connection and after reconnect. Batches carry an `epoch` and a `seq`. The store skips sequence numbers it has already seen in the same epoch. A gap, a new epoch, or a first change batch above seq 1 triggers a reload of every requested kind. Overlapping reloads are coalesced. A stream that fails or ends for any reason other than a refused member is reported as `closed` and opened again after a pause that doubles from one second to thirty. A half-open connection reports no error, so the store also watches for silence: a generation that sends nothing for thirty seconds before its confirmation, or that misses three of the Host's beats after it, counts as dead and the link reads `reconnecting`. The store then reads once from the Host. If the Host answers, only this stream is restarted; if it does not, or the restarted stream stays silent too, the store asks the Connection for a new one.

A failed `act` or `undo` returns `unavailable`. When the Host answered it with its own error, `reason.params.hostError` carries the message, so a page says what failed instead of reporting a lost connection. A `gateway/internal` failure is told apart by one further read: if that read fails too, the Host is unreachable, `hostError` is absent, and the store asks for a new connection. While a kind reloads, an entity that a patch changed after the load began keeps the patch's version, and an entity with a higher revision than the loaded copy wins.

A short loss is not announced. The store takes the Connection's `lossNoticeMs` (5 seconds by default): `link` reads `live` that long, an action waits while no member lease is held, and an action whose input carries a `requestId` is sent again each second until the Host takes it or the time ends.

The member lease that `ctx.uiSpaceMemberAccess` publishes scopes the cache. When the connection drops while the member's presentation is retained, loaded entities stay readable, the link is `reconnecting`, and writes are refused; the cache is kept after reconnecting only if the same person is signed in. A lookup of that person that does not reach the Host is repeated up to five times, and a connection dropped during the lookup leaves the rows in place. An action or undo that was sent and lost its connection returns `unavailable` with `reason.params.resultUnknown`, because the Host may have run it; only an input with a `requestId` is sent again. When the lease otherwise ends or another member signs in, the cache is cleared, the stream is replaced, and the requested kinds load for the new member. Entities arrive as the signed-in member may read them, so per-member flags such as Inbox read marks and snoozes never mix. Disposal stops the stream, cancels calls in flight, and makes later calls return `unavailable`.

The Host binds a signed-in member (not the local owner it binds without a sign-in) to single calls only, and refuses that member's change stream with `workspace/unauthenticated`. The store then loads the requested kinds with `workspace.query` and reports `live`. A read-only guest and every other signed-in member therefore see their own actions at once, but not changes made by others until a kind is loaded again. The exceptions are access and roles: on a `space/changed` notice that says an edit request was filed, decided, or withdrawn, that access was granted or revoked, or that a member joined or changed role, the store reads the requested `person`, `file_access`, and `file` kinds again. The local owner, who has a change stream, gets the same read, because such a change leaves file revisions as they are while the `stoppable` mark of a file being written may change.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Workspace domain](../workspace-domain/README.md) — the Host registries, actions, activity, undo, and the `workspace` Remote this store reads.
- [Client store](../../client/store/README.md) — the snapshot-store engine that holds the state.
- [Experimental packages](../README.md) — incubation status and publication policy.

<a id="model-experience"></a>
## Model Experience

None, as this browser plugin registers no model-facing input.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Whole kinds.** A requested kind is cached whole as the member may read it; there is no server-side filter or paging in the cache.
- **Copy.** Reasons are dictionary keys; the pages that show them own the English and Chinese text.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
