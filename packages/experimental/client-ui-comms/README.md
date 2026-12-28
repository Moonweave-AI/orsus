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

The sender reviews a session excerpt and the conversation members before attaching it. The shared card expands only the confirmed text. Sending immediately clears the composer. A failed message returns to an untouched composer. If a new draft has started, the failed message stays separate in the open conversation. Retry sends its original text, files, references and reply targets. Changes to membership or reply settings block retry. The preview flags omitted history or text and warns when the host cannot report the excerpt range. Conversation details can hide existing messages for the current member. The author or group creator can confirm deletion of an individual message. The global sidebar owns the conversation list. Reopen it from the thread header without leaving the conversation. Until conversations or messages have arrived, the list and the thread show that they are loading rather than that there are none, and a reconnect keeps the last known rows. The excerpt stays aligned with its title when expanded. The header keeps the name and any paused or retired status. Activity and approval prompts appear in the thread without repeating in the header.

Avatar activity reads live Session status before the Session list. Open workspace rows alone do not mark an agent as running. A selection override assigns the Session to one agent at a time. Beside a Session in which an Agent answers a conversation, the page shows that Agent by the conversation's `agentSessions` (the Session in which each Agent answers there, from [workspace-comms](../workspace-comms/README.md)), unless a selection was made for that Session.

A new Session shows the selected agent in its heading and the workspace name only in the picker. An empty message thread announces “No messages yet” once.

The composer toolbar in a writable channel exposes `messages.composer.worker` to [Agent Teams](../client-ui-agent-team/README.md#use-this-package) while online.

Mount the package in a Web profile after the workspace store and the sidebar. The organization profile mounts it.

```yaml
- name: '@moonweaveai/orsus-experimental-client-ui-comms'
```

It registers the `comms-messages` main panel with its sidebar entry, mounts the permission control in `conversation.input.permission` and the branch control in `conversation.composer.location`, and renders inline Session and channel approval bars over the shared `inbox` store cache. The Inbox page (`comms-inbox`), its badge, notifications, and `uiCommsOpenInboxItem` live in [client-ui-home-inbox](../client-ui-home-inbox/README.md).

A long thread draws only the messages near the window. Screen readers hear each drawn message's place among all of them; a linked or searched message is drawn and scrolled to, and sending shows the newest end. Selecting all of the page draws the whole loaded thread.

<a id="understand-the-implementation"></a>
## Understand the implementation

The Messages page and the Session controls are components that take props, fed by containers. Containers expose a `hooks` compartment of observables that the renderer binds to selector hooks, so components never subscribe. Copy lives in typed `zh` and `en` dictionaries registered under `comms-messages` and `comms-session`. Styles use only product tokens.

A member whose Space role is guest reads Sessions and conversations without writing: a notice heads the Session transcript, the Session and Messages composers take nothing, stored approvals are locked, and standing allowances cannot be revoked. The Host remains the authority on every write. The Session stop control is off, and Messages offers no reaction, reply, pin, forward, deletion, new conversation, or conversation setting. An approved edit request for one Session removes the transcript notice and unlocks that Session's composer and stop control as soon as the decision arrives, until the grant is taken back; other Sessions stay locked, and restoring, stored approvals, and standing allowances stay refused.

Actions are the names registered by [workspace-comms](../workspace-comms/README.md). A decided approval has no undo, and only owners and admins see the approve and deny controls. The Undo offered after removing a member or reverting all changes leaves the screen when the next action starts; undoing a revert is refused when files were edited afterwards.

In a Work Session, a stored permission request renders above the composer as the approval card and labels the header as waiting while no turn is running. Under the latest completed turn, an active allowance of the Session's agent is named with a Revoke action; an archived Session names none. The branch menu copies the working branch name. The branch menu's Review changes opens the right sidebar's Review tab. On an archived Session the banner names how many group chats carry the Session's card. A workspace action an agent asks for reads as the Inbox sentence with its values listed, never as stored keys. An archived Session is read-only and shows no approval bar. Stored approval cards offer only the lasting choices the Host accepts for the request.

The permission chips of the composer footer and the Messages header close after a choice and return focus to the chip. A choice that raises the Session, its agent, or every agent of a conversation to Full access first opens a risk acknowledgement that names whom the change reaches. Cancelling keeps the previous mode.

A handoff at its limit shows a banner with "Allow 2 more" (absent, with the reason, once the deployment limit is reached) and "I will take over". The URL names the open conversation: `#/messages/open/<id>` shows a not-found state for an id the viewer cannot read, never another conversation. Without an id, the page opens the most recently active group. Conversation search, mute, hide, leave, linked work sessions, the channel permission control and the WeChat / QQ setup sit in the details panel. While the [WeChat page](../client-ui-messages/README.md#wechat-page) is mounted, the panel opens it and the setup button names QQ only. Plugins add entries below the sidebar's conversation list through `messages.sidebar.footer`. A group composer names the agents the draft will reach, from its mentions, the names in its text and the Host's next recipient, and lets the sender pick an agent; a direct message shows the agent’s model in Details. Attached files travel with `sendMessage`. A file card reads its bytes only when asked, with `readAttachment`: a PNG, JPEG, GIF, WebP, AVIF, or BMP image opens in the image preview, and every other file, SVG and HTML included, is downloaded. A failed read is reported under the card. A quote or a card's suggested text enters only the composer of the conversation it came from, once; switching conversations drops it, closes the open thread, and ends an edit. A message's menu quotes it into the composer, copies it, or opens a work session for its agent; the header opens one for the lead. That menu opens at the pointer on a right click, or at the focused message with the context-menu key or Shift+F10. A group's settings include mute. Search is a popover under the header, and the paperclip opens a reference picker for local files, sessions and members. Sessions includes eligible Home and Chat conversations alongside open work sessions. Selecting one shows the excerpt and recipients for review before attachment. In a message, focus the excerpt title and press Enter or Space to expand or collapse the shared text. Select any part to copy it. The Host marks speaker labels for previews and messages. Older session excerpts with a title and a single one-line question and answer also show localized labels. Choose **View original** to copy the exact exchange. Other older excerpts stay in plain text. A message can be forwarded or turned into a task; a group's settings hold its goal, who replies, and its handoff limit, and the thread shows a banner when a handoff hit that limit. Attachments are limited to 25 MB. While a message uploads, the sender can draft and send the next one; each message is posted at once with its own request id. One the Host has not taken after 20 seconds reads as not delivered and offers a retry with the same id, so it is stored once. A message that did not reach the Host is posted again when the connection returns. Thread replies follow the same rules inside their thread. Above the composer, one row for each agent of the current round says whether it waits, starts, works, waits for approval, finished, failed and why, was stopped, or was interrupted, with its running time, its session, and Stop or Continue; an approval is answered from the row. Stop turn ends the whole round. A stop or continue shows at once and says so, with a retry, when it fails or gets no answer within 10 seconds. The round block can be folded and opened. It is open until all agents finish, then folds to one line. A block the person folded stays folded until an agent asks for an approval; the choice lasts until the page is reloaded. The line an agent posts when its turn was stopped, interrupted, failed, or ran out of steps reads in the reader's language and says what to do. A forwarded copy offers no Edit. Deleting the open group returns to `#/messages`. Adding a member replaces the group details with a searchable list and returns to them. Removing a member offers Undo; removing the lead hands the lead to the next agent, and Undo restores both. Cancelling Leave or Delete in group settings returns to the unsaved edits.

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

- **Similar requests.** The stored approval bars offer the session and from-now-on answers for a call that carries `similar` or is repeatable, never for one that needs its own decision, and say under the buttons what `similar` covers.
- **Replaced pages.** Messages replaces the former Space chat page; Inbox belongs to [client-ui-home-inbox](../client-ui-home-inbox/README.md), and Home reads the `inbox` kind through `workspaceDecider`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
