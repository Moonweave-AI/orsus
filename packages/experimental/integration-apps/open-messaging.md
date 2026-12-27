# Matrix rooms, JMAP Mail and Apprise

English | [中文](open-messaging.zh.md)

Check the connection, destination and full text before approving any send. The service can accept a request even when final delivery fails. If a receipt is missing, check the destination before retrying.

## XMPP, IRC and Gitter

Join one unencrypted room in a [Matrix client](https://spec.matrix.org/latest/client-server-api/). Check that messages reach the intended network. Enter your Matrix homeserver URL, access token, full alias and internal room ID (such as `!team:matrix.example.org`). Create a connection per room. For XMPP and IRC, an operator must already run a compatible bridge. Ask that operator for the actual alias.

| Service | Example Matrix alias | Address for sending |
| --- | --- | --- |
| XMPP group chat via [Bifrost](https://github.com/matrix-org/matrix-bifrost/wiki/Address-syntax) | `#xmpp_team_conference.example.org:matrix.example.org` or [`#_bifrost_team_conference.example.org:matrix.example.org`](https://joinjabber.org/tutorials/gateways/matrix/) | `team@conference.example.org` |
| IRC via [matrix-appservice-irc](https://matrix-org.github.io/matrix-appservice-irc/latest/bridged_networks) | `#_oftc_#team:matrix.example.org` | `oftc/#team` |
| [Gitter on Matrix](https://matrix.org/blog/2020/12/07/gitter-now-speaks-matrix/) | `#community_room:gitter.im` | `community/room` |

Every operation verifies alias resolution and membership. Use `rooms.list` to obtain the exact address. Use `messages.list` for history, passing `next` as `from` until null, even after an empty page. Only messages with readable bodies appear. Use `messages.send` with `address` and `body` for plain text. A Matrix event ID confirms acceptance in the room. Orsus cannot verify bridge availability or onward delivery. It does not connect directly to XMPP or IRC servers.

## JMAP Mail

Enter the [JMAP server](https://jmap.io/spec/rfc8620/) URL and a bearer token or Basic credentials. The session path defaults to `.well-known/jmap`. Enter a relative path if your provider uses another endpoint. The advertised API must use the configured origin and path prefix. Redirects are unsupported.

Use `mailboxes.list` and `identities.list` with an offset equal to the number already returned. Use `messages.list` with an optional `mailboxId` and pass `next` as `offset` until null. Use `messages.read` with an email ID for text. A true `more` on this read indicates truncated text.

[Submitting mail](https://jmap.io/spec/rfc8621/) requires the primary mail account to allow writes and submission, with Drafts and Sent folders. Use `messages.send` with a matching `identityId` and `from`, one `to`, a subject and a plain text body. Failed submission can leave a draft. If `submitted` is true and `filed` is false, check Sent and Drafts without resending.

## Apprise

Use an [Apprise API](https://github.com/caronc/apprise-api) server with Basic authentication, JSON status and saved configurations. Enter the configuration ID as a secret. `server.status` checks stateful mode and reports degraded service. It cannot validate the configuration ID or recipient list. Check tag membership on the server. `notifications.send` sends a plain text `body` to every destination matching one `tag`. The tag accepts letters, digits, underscores and hyphens. Broadcast tag `all` and arbitrary URLs are excluded. A failed request can still reach some recipients.
