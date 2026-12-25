---
description: "Web pages of the communication kinds: Messages and the Session chrome, read from the workspace store."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-comms

English | [中文](README.zh.md)

## Summary

This package provides the Messages page and the Session conversation controls. Containers read `group`, `message`, `inbox`, `session`, `checkpoint`, `allowance`, and `person` from the workspace store and run every change through the store's `act`.

A guest of the Space reads Sessions and conversations without writing, except in a Session an owner or admin has approved for them.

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

Mount the package in a Web profile after the workspace store and the sidebar. The organization profile mounts it.

```yaml
- name: '@moonweaveai/orsus-experimental-client-ui-comms'
```

It registers the `comms-messages` main panel with its sidebar entry, mounts the permission control in `conversation.input.permission` and the branch control in `conversation.composer.location`, and renders inline Session and channel approval bars over the shared `inbox` store cache. The Inbox page (`comms-inbox`), its badge, notifications, and `uiCommsOpenInboxItem` live in [client-ui-home-inbox](../client-ui-home-inbox/README.md).

<a id="understand-the-implementation"></a>
## Understand the implementation

The Messages page and the Session controls are components that take props, fed by containers. Containers expose a `hooks` compartment of observables that the renderer binds to selector hooks, so components never subscribe. Copy lives in typed `zh` and `en` dictionaries registered under `comms-messages` and `comms-session`. Styles use only product tokens.

A member whose Space role is guest reads Sessions and conversations without writing: a notice heads the Session transcript, the Session and Messages composers take nothing, stored approvals are locked, and standing allowances cannot be revoked. The Host remains the authority on every write. The Session stop control is off, and Messages offers no reaction, reply, pin, forward, deletion, new conversation, or conversation setting. An approved edit request for one Session removes the transcript notice and unlocks that Session's composer and stop control as soon as the decision arrives, until the grant is taken back; other Sessions stay locked, and restoring, stored approvals, and standing allowances stay refused.

Actions are the names registered by [workspace-comms](../workspace-comms/README.md). A decided approval has no undo, and only owners and admins see the approve and deny controls. The Undo offered after removing a member or reverting all changes leaves the screen when the next action starts; undoing a revert is refused when files were edited afterwards.

In a Work Session, a stored permission request renders above the composer as the approval card and labels the header as waiting while no turn is running. Under the latest completed turn, an active allowance of the Session's agent is named with a Revoke action; an archived Session names none. The branch menu copies the working branch name. The branch menu's Review changes opens the right sidebar's Review tab. On an archived Session the banner names how many group chats carry the Session's card. A workspace action an agent asks for reads as the Inbox sentence with its values listed, never as stored keys. An archived Session is read-only and shows no approval bar. Stored approval cards offer only the lasting choices the Host accepts for the request.

The permission chips of the composer footer and the Messages header close after a choice and return focus to the chip. A choice that raises the Session, its agent, or every agent of a conversation to Full access first opens a risk acknowledgement that names whom the change reaches. Cancelling keeps the previous mode.

A handoff at its limit shows a banner with "Allow 2 more" (absent, with the reason, once the deployment limit is reached) and "I will take over". The URL names the open conversation: `#/messages/open/<id>` shows a not-found state for an id the viewer cannot read, never another conversation. Without an id, the page opens the most recently active group. Conversation search, mute, hide, leave, linked work sessions, the channel permission control and the WeChat / QQ setup sit in the details panel. A group composer names who replies next and lets the sender pick an agent; a direct message shows the agent's model and has no settings dialog. Attached files travel with `sendMessage`. A file card reads its bytes only when asked, with `readAttachment`: a PNG, JPEG, GIF, WebP, AVIF, or BMP image opens in the image preview, and every other file, SVG and HTML included, is downloaded. A failed read is reported under the card. A quote or a card's suggested text enters only the composer of the conversation it came from, once; switching conversations drops it, closes the open thread, and ends an edit. A message's menu quotes it into the composer, copies it, or opens a work session for its agent; the header opens one for the lead. That menu opens at the pointer on a right click, or at the focused message with the context-menu key or Shift+F10. A group's settings include mute. Search is a popover under the header, and the paperclip opens a reference picker for local files, work sessions and members. A message can be forwarded or turned into a task; a group's settings hold its goal, who replies, and its handoff limit, and the thread shows a banner when a handoff hit that limit. Attachments are limited to 25 MB. While a message with files uploads, the composer holds still and cannot send it again; a failed send keeps the text and files. A forwarded copy offers no Edit. Deleting the open group returns to `#/messages`. Adding a member replaces the group details with a searchable list and returns to them. Removing a member offers Undo; removing the lead hands the lead to the next agent, and Undo restores both. Cancelling Leave or Delete in group settings returns to the unsaved edits.

<a id="further-exploration"></a>
## Further Exploration

- [Workspace comms](../workspace-comms/README.md) — the kinds and actions the pages use.
- [Client workspace store](../client-workspace-store/README.md) — the entity cache and `act`.

<a id="model-experience"></a>
## Model Experience

None, as the pages read workspace kinds and register no model inputs or tools.

#### KV Cache effect

Independent; the package contributes nothing to a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Branches and checkpoints.** The composer chip shows the registered project folder’s Git branch when available. Its menu opens conversation branches and creates a checkpoint when a work session follows the current Session. The Session summary's changes page lists the checkpoints and restores one after confirmation. "Revert all" returns to the start of the Session while the Host still holds the restore point of the first turn, and otherwise to the oldest checkpoint with files.
- **Worktrees and start checkpoints.** For the connection's owner the branch menu opens a branch in its own worktree, returns to the project folder, and removes the worktree, and the header names the worktree. The branch dialog of Chat offers a separate worktree, on by default, on a new Git branch that starts with the source Session's current files. The checkpoint list labels the automatic start checkpoint and says why one was not saved.
- **Approval cards.** The Session approval bar, the channel approval bar and Inbox approval rows render the action cards of client-ui-approval from the approval's tool call arguments; an approval without a card keeps the raw arguments. The Inbox projection carries no action class or continuation record, so a row shows the same card for foreground and unattended approvals. Open in takeover appears only while the [Environment tab plugin](../client-ui-environment-view/README.md) is loaded; it opens the browser surface in the approval's Session. In the Session approval bar, a request to restore a checkpoint and a command that discards uncommitted work use the review form of the request card.
- **Replaced pages.** Messages replaces the former Space chat page; Inbox belongs to [client-ui-home-inbox](../client-ui-home-inbox/README.md), and Home reads the `inbox` kind through `workspaceDecider`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
