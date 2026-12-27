# Account communications

English | [中文](account-communications.zh.md)

Each connection uses the configured account. Its check performs the same read as the first view. Checking an RCS connection queries Google about the configured recipient. Authorize that lookup before connecting. A successful read cannot establish permission to send. The adapters do not register a webhook or consume incoming message queues.

## Text messages

Use `connection.list` to read the first page and `messages.send` to propose one text with `to` and `text`. Review the connection, destination, and exact text. Approval covers one dispatch. Check the provider before retrying uncertain results. A receipt does not guarantee final delivery.

| App | Access and supported operations |
| --- | --- |
| [Signal](https://github.com/bbernhard/signal-cli-rest-api/blob/master/doc/EXAMPLES.md) (`signal`) | Supply the root URL of your already linked signal-cli-rest-api bridge and its E.164 account number. Read groups and send to one E.164 number or one returned `group.*` ID. This independent bridge requires authorization on the linked account. Orsus never links devices or drains Signal's receive queue. |
| [iMessage](https://docs.bluebubbles.app/server/developer-guides/rest-api-and-webhooks) (`imessage`) | Supply the root URL and password of your BlueBubbles server on a Mac with authorized Messages access. Bind one existing `iMessage;-;…` or `iMessage;+;…` GUID. Read recent texts and send with AppleScript to the exact same GUID. SMS and ambiguous `any` GUIDs are refused. No private API extension is required. |
| [RCS for Business](https://developers.google.com/business-communications/rcs-business-messaging/guides/build/messages/send) (`rcs`) | Use an OAuth token with the RCS Business Messaging scope, an approved transactional agent ID, and one consenting E.164 recipient. A test agent requires a registered tester. Read [device capabilities](https://developers.google.com/business-communications/rcs-business-messaging/reference/rest/v1/phones/getCapabilities) and send transactional text only to that number. This metered app is blocked in free-only mode. No automatic SMS fallback. |
| [WPS Collaboration](https://open.wps.cn/documents/app-integration-dev/wps365/server/im/message/get-chat-message) (`wps-collaboration`) | Use a WPS 365 app ID, app key, app access token, and one chat ID. Grant `app:kso.chat_message.readwrite` and add the bot to the chat. Read recent text and [send text](https://open.wps.cn/documents/app-integration-dev/wps365/server/im/message/single-create-msg) only in that chat. The client uses [KSO-1 signing](https://open.wps.cn/documents/app-integration-dev/wps365/server/api-description/signature-description). |

Prefer a loopback bridge on the host. Remote bridges require HTTPS. Remote Signal access additionally requires a bearer-authenticated gateway. BlueBubbles uses a password in the query string, so exclude request URLs from proxy logs. Protect bridges from public access. Renew expired RCS and WPS tokens on the connection.

## Tencent Meeting

For `tencent-meeting`, configure an [internal enterprise application](https://meeting.tencent.com/support/topic/510/) with AppId, SdkId when assigned, SecretId, SecretKey and a registered enterprise user ID. Grant meeting list and scheduling permissions for that user. Keep the server clock synchronized.

- [`meetings.list`](https://meeting.tencent.com/support/topic/524/index.html) returns the first page of current and upcoming meetings without meeting passwords or join links.
- [`meetings.schedule`](https://cloud.tencent.com/document/product/1095/42417) schedules a single meeting after approval. Enter `subject`, `start` and `end` with explicit UTC offsets. Use whole seconds and a future interval. No invitees are added.

## Availability and evidence

[Roblox announced Guilded's sunset for the end of 2025](https://devforum.roblox.com/t/update-on-guilded-and-communities/3966775). There is no Guilded connector. The five available adapters were tested against [local HTTP fixtures](tests/account-communications.spec.ts) with synthetic credentials. No live account, bridge, send, or meeting creation was tested.
