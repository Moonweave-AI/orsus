---
kind: upgrade-guide
description: "Workspace comment mutations require the acting person and an expected body for edits."
---

# Workspace comment authorization

English | [中文](guide.zh.md)

## Change

Workspace Remote callers must pass `actorId` to `editComment` and `markNotices`. Editing also requires `expectedBody`; concurrent edits now fail instead of overwriting another person's text. Creating a comment requires the author's current comment and fixed-source-read permissions. New comments may have an empty body only when they include authorized attachments; historical empty records remain readable.

## Migration

1. Pass the actual person's identity on comment edits, thread resolution, deletion, and notice updates. Pass the body captured when editing began as `expectedBody`; retain the draft and reload on conflict.
2. Upload discussion files with `uploadCommentAttachment`, then send only `{ pageId, revisionId }` references in `addComment.attachments`. Render them through `readCommentAttachment` with the current viewer and fixed revision.
3. Pass explicit `mentionedPrincipalIds` selected from the directory. An empty list disables legacy body mention matching; editing text never starts an AI reply. Send `selection: { quote, ranges }` for text selections, with each range containing its block identity and half-open character offsets in the fixed revision.
4. Verify that a comment-only member can attach a file but cannot create an arbitrary child page, unauthorized attachment reads fail, stale edits preserve the current body, and resolved threads reject replies until reopened. See the [controller reference](../../../../packages/api/space-controller/README.md).
