---
kind: upgrade-guide
description: "Space execution now requires explicit instructions, selected inputs and a conversation choice; saved views require an actor."
---

# Explicit workspace task inputs and view authorization

English | [中文](guide.zh.md)

## Change

Workspace Remote consumers must supply `instruction`, `inputPageIds`, and `sessionId` to `spaceController.prepareRecordRun`. Page titles and bodies no longer become task instructions implicitly. `inputPageIds: []` selects no source material; `sessionId: null` requests a new session. An existing session must belong to the same person and AI member and have no unfinished attempt. For mount-bound execution, its immutable directory must resolve to the selected workspace's canonical path; a mismatch now rejects reuse. The confirmation review includes the selected input revision identities and conversation. `spaceController.saveView` now requires `actorId` and checks current write permission.

## Migration

1. Replace body-derived task briefs with an independently editable instruction field. Pass selected page IDs, including uploaded files, images, or refreshed external pages, in `inputPageIds`. Include a selected excerpt's page and its half-open `pinRanges`; block selections also need `blockId`. Send the source revision captured with the selection as `expectedRevisionId` so changed text produces a conflict instead of applying old offsets to new content.
2. Load available conversations through `taskSessions({ agentId, actorId })`. Send the chosen `sessionId`, or `null` for a new session. Choose a new session when the existing conversation directory differs from the selected mount. Preserve these fields when resending a confirmed preview; changed input requires a new preview.
3. Pass the acting person's `actorId` on every `saveView` request. Do not substitute the assignee or a privileged account.
4. Confirm that blank instructions are rejected, an input changed after preview requires fresh confirmation, a selected idle session retains its identity, a different mount directory rejects reuse, and a caller without write permission cannot save a view. See the [controller reference](../../../../packages/api/space-controller/README.md) for the complete execution behavior.
