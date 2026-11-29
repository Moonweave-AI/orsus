---
description: "Show Space chat channels and direct messages, work Sessions started from them, structured bus cards with actions, and message-to-task conversion."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-space-chat

English | [中文](README.zh.md)

## Summary

This package adds the Chat page. It is a Web main panel with a sidebar entry and a Host controller under `chatPage`, backed by [`space-chat`](../space-chat/README.md). One page lists the signed-in member's channels and direct messages, creates group channels with active members of the same Space, shows each conversation's messages with structured cards for projected bus envelopes, takes a composer with resident mentions in channels, starts a work Session from a conversation or message, and turns a message into a Space task. Every failed or partial result is shown to the member in place.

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

The rail groups conversations as Needs you, Pinned, Groups, Channels, and Direct with hidden ones behind a toggle. One New sheet takes a To field: one recipient opens the direct message, two to the configured cap create a group with a name, an outcome, and a lead agent. A group's details panel edits the outcome, lead, and members, and handoff pills show agent-to-agent exchanges with a Stop. Command-K searches messages. Agent avatars come from `open-bot-avatar` (MIT): still images in rows and animation only in the open conversation. The `uiNewMessage` command opens the New sheet for the command palette. A work Session started from a conversation is linked to it (`chat_link`, members only) and shown as a status chip in the thread header and details panel that opens the Session; no summary is posted back because no Session-end signal exists. In a group the composer has a **Replies from** menu that routes one message to a chosen agent instead of the group rule, and returns to the rule after sending. A banner under the header names each agent waiting for the viewer’s decision and opens its direct message. Messages with replies show a reply count that opens the message and its replies; a working agent shows the message it is answering; the details panel lists the newest files of the conversation. Search can be limited to the open conversation and loads older results. The New sheet has an **Agents** tab that lists only agents. A member who is archived or retired stays in the history as a read-only member.

Mount the Host half on a Host that loads [`space-chat`](../space-chat/README.md), [`agent-bus`](../agent-bus/README.md), [`resident`](../resident/README.md), [`org`](../org/README.md), the Space registry, and [`space-peer-auth`](../space-peer-auth/README.md); a missing service fails at load. Enable the package as a Web Client plugin to add the Chat entry to the sidebar. The browser half mounts the generated `chatPage` Remote contribution of this package, then waits for `remote.chatPage`, so the page stays idle until the Host controller is mounted.

```yaml
- name: '@moonweaveai/dsh-experimental-client-ui-space-chat'
  config:
    spaceChat:
      messageLimit: 200
      contentMaxChars: 4000
```

### What the page must supply

| Supplier | What it provides |
|---|---|
| Host | The Remote routes below, served by `SpaceChatController` under `chatPage`, each acting only for a verified Space member Peer. |
| `space-peer-auth` | The member's proof. It lists exactly `chatPage/listChannels`, `chatPage/createChannel`, `chatPage/openDirect`, `chatPage/workContext`, `chatPage/getTimeline`, `chatPage/getRunReply`, `chatPage/getAttachment`, `chatPage/listReferences`, `chatPage/post`, `chatPage/convertToTask`, `chatPage/reassign`, `chatPage/freeze`, and `chatPage/escalate` on its unary allowlist. A call to any other route does not carry the proof. |
| `space-chat` | Channels, membership checks, delivery results, card actions, and idempotent conversion. The Host controller verifies the requested creation scope and resolves invitees within the caller’s Space. |
| `agent-bus` and `org` | Envelopes and threads behind cards, and circle names for channel and card target names. |
| `resident` and the Space registry | Resident and principal display names. |
| Browser | `remote.chatPage`, `slots`, and `locale`; the optional `uiWorkspace` and `inputTriggers` services together add the work Session actions. The page needs no profile, route, or Space id from its host panel: the Space is the verified member's own. |

Every call needs a Space member who signed in through `space-peer-auth`. The Host rejects any other caller with `space-chat/unauthenticated`, and the page tells the member to sign in. While no Space exists or is chosen, the page offers Create or choose a Space, which opens the Space home.

### Configuration

All fields are optional and live under `spaceChat`.

| Field | Default | Meaning |
|---|---|---|
| `messageLimit` | 200 | Most recent messages returned with one timeline. The page says when older messages were left out. |
| `contentMaxChars` | 4000 | Longest message text and longest freeze reason, in UTF-16 code units. Longer text is rejected before the service is called. |
| `workContextMessages` | 20 | Most recent messages quoted into a work Session started from a whole conversation, from 1 to 200. |
| `workContextMaxChars` | 16000 | Most quoted message text, in UTF-16 code units, up to 64000. The oldest messages are dropped first; a single message over the limit is cut and marked truncated. |
| `agentStepPollMs` | 4000 | Milliseconds between reads of the agent activity projection while an agent works in the open conversation, at least 1000. The projection has no change feed, so the page polls. |

### Remote routes

| Route | Effect |
|---|---|
| `chatPage/createChannel` | Store a channel scoped to the verified member’s Space, with the caller, any selected active Space members, and an optional topic. |
| `chatPage/listChannels` | Conversations where the member is a listed member, each with kind `channel` or `dm` and member names, and the contacts: unarchived residents, then active people, of the member's Space, each with its current direct message when one exists. |
| `chatPage/openDirect` | Finds or creates the direct message with one current contact. A `dm` request to `createChannel` takes the same path. |
| `chatPage/workContext` | Checks current channel membership and returns draft text quoting one message, or the latest messages, with the channel and message ids. Attachments and content references are not quoted. |
| `chatPage/getTimeline` | One channel with its latest messages. A projected message carries its card. |
| `chatPage/listReferences` | Search sources the verified channel member can open in the current Space. |
| `chatPage/getAttachment` | Fetch a file stored with one message after verifying current channel access. |
| `chatPage/markRead` | Acknowledges the timeline through a message in that channel and returns the verified member’s remaining unread count. |
| `chatPage/listReferences` | Finds currently readable pages and bound Sessions for the channel composer. |
| `chatPage/getAttachment` | Reads a selected file stored with the referenced channel message. |
| `chatPage/post` | Stores a message and returns one delivery result per target resident. |
| `chatPage/convertToTask` | Calls `convertToTask` with the member's own Space. A message that already has a task returns it. |
| `chatPage/reassign` | Sends `handoff` to a resident and changes the linked task owner. |
| `chatPage/freeze` | Freezes the card's bus thread with a reason. |
| `chatPage/escalate` | Sends `escalate` on the card's bus thread. |
| `chatPage/leaveGroup`, `chatPage/deleteGroup`, `chatPage/restoreGroup` | Leave a group, delete it as its creator, or restore it within the retention. The Remotes are not on the peer-auth proof allowlist. |
| `chatPage/editMessage`, `chatPage/deleteMessage`, `chatPage/restoreMessage`, `chatPage/reactMessage`, `chatPage/pinMessage` | Edit or delete the member's own message, restore a deletion, react, and pin. |

A refusal from `space-chat` or the bus becomes `space-chat/rejected` with the source and error code, and the page shows localized text for known codes. A request with a blank or over-long field becomes `space-chat/invalid-request`. Any other failure propagates and the page shows a generic notice.

### What the page shows

For a Duty delivery, the channel shows completed assistant Markdown from the resident Session for the original message. Open Run displays the same reply in a sheet. Replies with additional unassociated user or channel input are withheld. Conversation history, reasoning, and raw tool output stay in the Session. A pending approval in a directly addressed channel Session takes the composer seat when the native Session approval handler owns the request. Answering it rechecks current channel access and the message’s recorded delivery. When the Human Inbox plugin routes a resident approval to its charter approvers, they answer it in their Inbox. The Agent actions menu in the run header requires write access to that resident’s persona page. Each operation opens a confirmation dialog that returns focus to the menu button on cancellation. Reassign queues the original request through another channel resident’s Duty admission and preserves the original transcript. Escalate sends the original request to the inbox of an active channel member named by the charter. Freeze requires a reason, restricts that exact Session, and retains queued input.

The channel rail contains the creation and refresh actions and has two sections. Channels lists every conversation of kind `channel`. Direct messages lists every contact, residents first with an Agent tag and each with its unread count; choosing a contact without a conversation creates one, and older duplicate conversations stay listed below the contacts. Create channel opens a side sheet with a channel name, topic, and a picker for active Space members. The selected thread groups messages by local date and has an independently scrolling timeline and a fixed composer below it. Select the avatars in the header to open the channel roster. A direct message composer has no mention picker, because a person's message reaches the agent without one.

Where the Client mounts Workspace navigation, the thread header and each message offer Start work session. The page reads the quotation through `chatPage/workContext`, then opens a fresh native Session whose unsent draft shows it as one composer reference chip. Nothing reaches a model until the member sends the draft; sending replaces the chip with the quoted-untrusted-content frame, and the Session log records that full text as their message with the source channel and message ids.

| Part | Behavior |
|---|---|
| Channels | One button per channel with scope, member count, and a circle bus label for projecting channels. Counts reflect other members’ messages after your previous read position. The Chat sidebar badge adds the counts across your channels. A visible timeline acknowledges through its latest retained message when you reach it. The first channel opens by default. |
| Messages | Oldest first. A resident mention `@agent:<residentId>` of a channel member shows as `@Name`. Task and page references show as tags. A task reference marks a converted message. Reply quotes a message in the same channel and stores the reference on the new post. |
| Cards | A projected bus envelope shows its act (call for proposals, bid, award, handoff, escalation, meeting, and the other acts), thread state, priority, deadline, target, and freeze reason. |
| Card actions | Reassign needs a resident of the channel. Freeze needs a reason. Escalate asks for confirmation. All three are disabled, with an explanation, once the thread is frozen or closed. |
| Convert to task | In the message actions, available on hover, on keyboard focus, or on a touch screen, for a message without a linked task in the member's Space channel. |
| Composer | Enter sends, Shift+Enter adds a line, and typing @ opens the resident picker. Arrow keys move the selection and Enter inserts the mention token. The Mention button also opens the picker at the caret. The plus menu attaches selected files or images and inserts authorized page or Session references. A failed post keeps the draft. Each channel keeps its own draft across channel switches. While a post is pending the text field is read-only, so focus stays in it. Add opens native file and image selection or searches for a readable Space page, file-backed page, or bound Session. The draft retains selected items until sent or removed. Posted files are available to the channel’s current members. Opening a source link checks the viewer’s current access. |
| Delivery results | After a post, the message shows only the agents that did not get it: skipped with the reason (a direct message held back by quiet hours says when to send it again, as a date and time in the viewer’s locale), or failed with whether the message may already have arrived. A post that reached every targeted agent shows nothing. The page keeps results per channel until dismissed, so a result that arrives after the member switched channel is still shown on return. A channel with a failed delivery gets a Delivery failed marker in the list, and a page-level alert with a View button appears while another channel is open. Any failure is announced as an alert. |
| Partial results | A reassignment whose handoff was sent but whose task owner write failed is shown as an alert that names the task and says the owner may or may not have changed. A conversion whose task was created without its message link is shown as an alert that says not to convert again. |

Keyboard use: the message list is a focusable scroll area with an accessible name, and the Mention list closes on Escape, on an outside press, or when focus leaves it. Every control is a native button, select, text field, or form. Opening a card action moves focus to its first field, and Escape or Cancel returns focus to the button that opened it. After an action finishes, focus moves to its result. Results use `role="status"` for success and `role="alert"` for refusals and partial results.


### Accessibility and responsive behavior

The channel list has one tab stop. Up, Down, Home, and End move the keyboard cursor, and Enter or click opens the channel. The timeline is a labelled log and the mention menu closes with Escape. Focus rings use `:focus-visible`, and below a 900px panel width only the list or the thread shows. `Chat` accepts a positive-integer `longListThreshold` prop (default 100; invalid values throw `SpaceChatConfigError`); above it, messages use `content-visibility: auto`, so off-screen layout is skipped while messages stay in the accessibility tree. Client tests cover the timeline, read receipts, and keyboard interaction.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host entry `apply` mounts `SpaceChatController` on the `chatPage` namespace; the namespace name differs from `spaceChat` because a Remote namespace is also registered as a Context service of that name. The controller builds the actor `{ kind: 'human', principal }` from `ctx.verifiedSpaceMember(invocation.peer)` and never reads an actor, author, or Space id from a request. `getTimeline` reads each bus thread of a channel member once to attach cards. The browser half renders the returned views and maps every failed call to a localized notice.

The package keeps the Host and Client compiler faces apart. The wire types in `src/chat/types.ts` have no value imports and are shared; `src/chat/controller.ts` is Host-only.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host entry: configuration and controller mounting |
| [`src/client/index.ts`](src/client/index.ts) | Browser entry: page registration |
| [`src/chat/controller.ts`](src/chat/controller.ts) | Chat controller and its configuration |
| [`src/chat/types.ts`](src/chat/types.ts) | Wire types and the `space-chat/*` error codes |
| [`src/chat/mount.ts`](src/chat/mount.ts) | Dictionary, main panel, and sidebar registration |
| [`src/chat/port.ts`](src/chat/port.ts) | Typed view of the `chatPage` Remote namespace |
| [`src/chat/SpaceChat.tsx`](src/chat/SpaceChat.tsx) | Page: channel list and pane switching |
| [`src/chat/Thread.tsx`](src/chat/Thread.tsx) | One channel: timeline loading, posting, and delivery results |
| [`src/chat/Message.tsx`](src/chat/Message.tsx) | Message, card, and card actions |
| [`src/chat/Composer.tsx`](src/chat/Composer.tsx) | Composer and mention list |
| [`src/chat/DeliveryResults.tsx`](src/chat/DeliveryResults.tsx) | Per-resident delivery results |
| [`src/chat/model.ts`](src/chat/model.ts) | Times, mention parsing, and failure notices |
| [`src/chat/locales.ts`](src/chat/locales.ts) | English and Chinese copy |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Space chat](../space-chat/README.md) — channels, delivery, and card actions.
- [Agent bus](../agent-bus/README.md) — envelopes and threads behind cards.
- [Space peer authentication](../space-peer-auth/README.md) — verified member identity and the route allowlist.
- [Organization chart](../client-ui-org/README.md) — the sibling page that uses the same Host pattern.
- [Experimental packages](../README.md) — incubation status and publication policy.

-----

<a id="model-experience"></a>
## Model Experience

None, as this plugin registers no model-facing input. A message posted here reaches a resident through `space-chat`, which owns that frame and the [chat context quotation](../space-chat/README.md#model-experience); the quotation reaches a model only as a message the member sends from the new Session.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No live updates** — the page loads on open, on Refresh, and after each post or card action. It does not follow messages other people post.
- **Reassign to residents only** — a card can be handed to a resident of the channel. `space-chat` refuses a human owner for a linked task.
- **Conversion scope** — only a channel scoped to the member's own Space converts messages, with the default task title.
- **Newest messages only** — a timeline returns up to `messageLimit` messages and has no paging to older ones.
- **Delivery results and drafts are page-local** — they survive channel switches but are not stored. Reloading the page forgets them.
- **Task links** — a task shows as a tag with its id; the page does not open it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
