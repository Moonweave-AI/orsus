---
kind: package-reference
description: Authenticated source management and scoped message export for browser clients.
---

# @moonweaveai/orsus-experimental-api-messages

English | [中文](README.zh.md)

## Summary

This optional Host plugin exposes message runtime management through the authenticated Typert Gateway. It requires the message runtime and does not register model tools. The [browser plugin](../client-ui-customize/README.md) owns the corresponding settings controls.

## Table of Contents

- [Management](#management)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="management"></a>
## Management

Native storage authorization is an explicit authenticated action bound to the accepted directory and executable digest. It stops the current native runtime before invoking the verified executable interactively; background reconnection remains noninteractive. Content-free status observations end with their Remote lifetime. Historical sweeps and cancellation target accepted source names. QQ management uses only the provider accepted in profile settings; arbitrary URLs, executable arguments, and send actions are unavailable. Masked signing tokens are write-only native credential operations and never configuration values or response fields.

Exports stream an immutable, account-scoped JSONL snapshot with an expected record count. `exportMaxBytes`, `exportMaxJobs`, and `exportPageBytes` bound retained data, concurrent snapshots, and individual native pages. Defaults are 256 MiB, two jobs, and 256 KiB. Stream cancellation closes the native snapshot; process exit releases its memory. The browser starts a download only after complete delivery. Deletion requires explicit account acknowledgement and paused native capture, preserves other accounts and conversations, and revokes affected consumers and exports. See the [native implementation](../messages/service-rs/README.md) for deletion scope and retained copies.

Imports accept the version-one text JSONL export format for one paused authorized account. The controller binds staging to the current native runtime epoch; `exportMaxBytes` and `exportMaxJobs` also bound imports. Native storage validates every row and commits the complete archive in one transaction after checking its record count. Matching message identities update their records; unchanged repeats do not add revisions. Cancelled staging and process exit discard uncommitted rows. Importing captured records does not establish complete original-source history.

WeChat reading methods take an authorized account: `wechatAccounts`, `wechatConversations`, `wechatMessages` (newest first), `wechatContacts`, `wechatGroup`, `wechatImage`, and the `wechatFollow` stream. An account without a grant is a bad request, and a disabled or unavailable runtime fails with the stable message code. `wechatFollow` checks every `changeIntervalMs` (default 500) and emits the first marker and then each change; after the first marker it keeps checking through failed reads such as a runtime restart, and ends if the account loses its grant. `wechatImage` returns PNG, JPEG, GIF, or WebP images up to `imageMaxBytes` (default 8 MiB), else null. `wechatDiscover` and `wechatConnect` use the optional local onboarding provider and report `provider-disabled` when it is not mounted. Names and message text are untrusted data.

<a id="model-experience"></a>
## Model Experience

### Host management

#### What the model sees

No methods in this package are model tools. Later `messages_get` queries observe the accepted grants and any committed local deletion.

#### Token effect

Zero direct effect. Status, login images, credential inputs, and export streams do not enter model requests.

#### KV Cache effect

No prompt or tool definition changes originate here. The message tool owner controls subsequent results.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Native runtime and provider availability are deployment prerequisites. A provider process or successful login is not real-message acquisition acceptance. Media, integrated WeChat reauthorization, and complete-history guarantees remain unavailable. Export snapshots do not resume after native process exit.

### Dev Note

The runtime owns process replacement, grants, source jobs, and encrypted storage. This controller owns authenticated Remote operations and their browser lifetimes.
