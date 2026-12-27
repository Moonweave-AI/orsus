---
kind: package-reference
description: Message plugin configuration controls and the read-only WeChat page shared by Web and Desktop.
---

# @moonweaveai/orsus-experimental-client-ui-messages

English | [中文](README.zh.md)

## Summary

This optional browser plugin contributes configuration controls to the message plugin's row page in Plugins. Web and Desktop load the same client export. It edits native runtime settings and account/conversation grants through the existing revision-fenced Host configuration form, and adds a read-only WeChat page over the captured chats.

## Table of Contents

- [Composition](#composition)
- [Editing](#editing)
- [WeChat page](#wechat-page)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="composition"></a>
## Composition

The optional [message bundle](../messages-profile/README.md) mounts this plugin alongside `@moonweaveai/orsus-experimental-messages`, whose row id is `messages`. The page registers for `@moonweaveai/orsus-experimental-messages-profile#messages` in `plugins.row.config`. It is withdrawn when this browser plugin unloads. Neither plugin is added to the shipped default composition.

<a id="editing"></a>
## Editing

The page stages permission to run message queries, storage paths, the verified executable hash, lifecycle limits, authorized accounts, and authorized conversations. IDs are comma-separated; an empty conversation list permits all conversations in the authorized accounts. Save submits one atomic mutation fenced by the revision at the start of editing. Rejected saves retain drafts and show an error. Read-only or unavailable Host forms cannot be submitted. Provider credentials use a separate masked, write-only action and never enter configuration drafts. The Host applies accepted runtime changes before the next message query. The settings owner must remain enabled for its form to be served. Native storage authorization is an explicit button action bound to the accepted directory and executable digest; background startup cannot display macOS keychain dialogs. A paused WeChat source has a separate explicit action authorizing its fixed reader to use existing stored keys; enabling the source never initiates this action. A configured local QQ bridge exposes an enable switch, history synchronization, and the QQ copy’s login window instead of external provider registration. For files that WeChat downloads to a custom directory, authorize the absolute directory in the source’s `media.file_roots` array. Capture reads files directly in those directories only when their name, size and digest match the message. The source status displays aggregate download activity when the installed local QQ bridge reports it.

When the Host verifies packaged macOS Desktop executables, leave the executable and SHA-256 fields of the service or reader blank to use that bundled component. Explicit paths and digests still select the configured component. Choosing a packaged executable does not grant it access to credentials.

A source reporting `source_access_denied` displays the operating-system directory permission correction separately from generic acquisition failures. Local QQ preparation stages application launch mode on macOS; saving it preserves the client login across capture disposal. See the [message plugin](../messages/README.md) for launch ownership.

<a id="wechat-page"></a>
## WeChat page

The `wechat` main panel lists chats by newest message, groups with member counts and friends by name, with search and paging. `#/wechat`, `#/wechat/chat/<conversationId>`, `#/wechat/groups` and `#/wechat/friends` address it. A conversation loads older pages above the reader, shows captured pictures, and names every other attachment with its stored state. The details panel shows the owner, announcement and members of a group, or the recorded facts of a friend. Orsus cannot send WeChat messages from this page, and message text is rendered only as text.

While the page is open it follows one change stream of the shown account. A changed account is read again and merged by message id; a reader who scrolled up gets a new-messages button instead of being moved. A lost stream is reconnected after a delay that doubles up to a maximum, and the status line says so. Without a readable account the page offers discovery and connection, words every refusal with a next step, and links to the message settings. Locked source databases are reported in a notice.

The page adds a row below the conversation list of the Messages sidebar through `messages.sidebar.footer`, and provides `ctx.uiWechat.open()` to other pages. The plugin's `config` sets `listPageSize` (50), `messagePageSize` (50), `memberPageSize` (100), `catchUpPages` (4), `reconnectInitialMs` (1000), `reconnectMaxMs` (30000), `searchDebounceMs` (250) and `imageCacheEntries` (100). Page sizes are limited to 1000, and a first reconnect delay longer than the maximum fails at load.

<a id="model-experience"></a>
## Model Experience

### Authorization settings

#### What the model sees

These pages contribute no prompt or tools. Accepted account and conversation grants restrict later `messages_get` results owned by the Host message plugin.

#### Token effect

Zero direct token effect. Configuration controls, drafts and the messages shown on the WeChat page are not included in model requests.

#### KV Cache effect

The page adds no request tokens. Accepted authorization edits affect which records later message tools return; the tool owner determines the resulting history and cache behavior.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Accepted settings control periodic WeChat text sources, native reconnection, and managed QQ startup. Content-free health is observed independently of model Sessions. Historical synchronization is durable and cancellable. QQ preparation, credential replacement, login QR display, account export, and paused-source deletion use authenticated Host actions.
- WeChat discovery and replacement-key acquisition, native executable distribution, media management, and real three-platform collection acceptance remain unavailable. Source configuration alone does not establish successful acquisition.
- The contribution targets the documented `messages` profile row id. Other row ids need their own page registration. Native executable packaging and platform collection support belong to the Host plugin.

### Dev Note

The pages use shared primitives and locale dictionaries. WeChat page tests drive an invented account for live changes, paging, details, connection refusals and both languages. Tests cover atomic saves, revision conflicts, validation, unavailable/read-only forms, and fiber cleanup. A real Web profile test loads the bundle, saves settings, reloads the browser, and checks a 390px viewport.

For a paused local QQ bridge, the optional Host preparation configuration supplies absolute Python, official QQ app, and destination paths, plus preparation and stop timeouts. While local QQ capture is paused, the settings page can edit the app paths and timeouts. The Host uses the installed Apple Command Line Tools Python unless its profile specifies an interpreter. The settings action prepares the separate copy and stages its launch settings for Save. Enabling capture is a separate setting.
