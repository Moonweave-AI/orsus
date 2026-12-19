---
description: "Web pages of the communication kinds: Messages and the Session panel, read from the workspace store."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-comms

English | [中文](README.zh.md)

## Summary

This package ports the Messages and Session pages of the design lab to the product. Each page is a component that takes props; a container reads `group`, `message`, `inbox`, `session`, `checkpoint`, `allowance`, and `person` from the workspace store and runs every change through the store's `act`.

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

It registers the `comms-messages` main panel with its sidebar entry, mounts the Session panel in the Session header seat `conversation.session.header.utilities`, and renders inline Session and channel approval bars over the shared `inbox` store cache. The Inbox page (`comms-inbox`), its badge, notifications, and `uiCommsOpenInboxItem` live in [client-ui-home-inbox](../client-ui-home-inbox/README.md).

<a id="understand-the-implementation"></a>
## Understand the implementation

Containers expose a `hooks` compartment of observables that the renderer binds to selector hooks, so components never subscribe. Copy lives in typed `zh` and `en` dictionaries registered under `comms-messages` and `comms-session`. Styles use only product tokens.

Actions are the names registered by [workspace-comms](../workspace-comms/README.md). A decided approval has no undo, and only owners and admins see the approve and deny controls.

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

- **Session panel.** The header button appears only when a work session stores the open product Session id in `sessionId`; a Session without such a record shows no button, and creating the record is the `createSession` action.
- **Approval cards.** The Session approval bar, the channel approval bar and Inbox approval rows render the action cards of client-ui-approval from the approval's tool call arguments; an approval without a card keeps the raw arguments. The Inbox projection carries no action class or continuation record, so a row shows the same card for foreground and unattended approvals. Open in takeover appears only while the [Environment tab plugin](../client-ui-environment-view/README.md) is loaded; it opens the browser surface in the approval's Session.
- **Replaced pages.** Messages replaces the former Space chat page; Inbox belongs to [client-ui-home-inbox](../client-ui-home-inbox/README.md), and Home reads the `inbox` kind through `workspaceDecider`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
