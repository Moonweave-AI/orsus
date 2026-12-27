# Messaging, notifications and discussions

English | [中文](more-messaging.zh.md)

Connect one account per connection. Use `connection.list` to read the account or the first page shown below. The connection check runs this read. It cannot establish permission to send. Use `messages.send` with one destination (`to`) and `text`. Check the selected account, destination and complete text before approving. A provider receipt indicates acceptance, with no guarantee of final delivery. Before retrying a timed-out request, check the destination for duplicates.

| Service and upstream reference | Read | Send and limits |
| --- | --- | --- |
| [LINE](https://developers.line.biz/en/reference/messaging-api/) | Official Account bot profile | Push to one eligible user, group or room ID. Use a Messaging API channel token. |
| [Google Chat](https://developers.google.com/workspace/chat/api/reference/rest/v1/spaces.messages/create) | Joined spaces | Send to `spaces/ID`. Grant space list and message creation scopes. |
| [Rocket.Chat](https://developer.rocket.chat/apidocs/send-message) | Joined channels | Send by room ID. Use a personal token and its matching user ID on your server. |
| [Webex](https://developer.webex.com/messaging/docs/api/v1/messages) | Rooms | Send by room ID. Allow reading rooms and writing messages. |
| [Zoom](https://developers.zoom.us/docs/api/chat/) | Team Chat channels | Send to one channel with delegated user access. No meeting controls. |
| [Gotify](https://gotify.net/docs/pushmsg) | Recent titles with client token | Set `to` to `self`. The application token selects the actual recipient and is checked only when sending. Verify that both tokens belong to the intended account. |
| [Discourse](https://docs.discourse.org/) | Latest topics | Reply by topic number as the configured forum user. Public topic replies are visible to readers. |
| [GitHub Discussions](https://docs.github.com/en/graphql/reference/discussions) | Recent discussions in the configured repository | Comment by discussion number. Limit the token to that repository. |
| [KakaoTalk](https://developers.kakao.com/docs/en/kakaotalk-message/rest-api) | Signed-in user ID | Send to yourself with talk_message permission. Set `to` to an HTTPS link registered for the app. |
| [Messenger](https://developers.facebook.com/docs/messenger-platform/send-messages/) | Facebook Page identity | Use a Page token and Page-scoped recipient ID within the permitted response window. |
| [WhatsApp Business](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview) | Business sender number | Use Cloud API permissions. Send text within the customer service window to an international number without the plus sign. |
| [Viber](https://developers.viber.com/docs/api/rest-bot-api/) | Bot profile | Commercial bot sends to an existing subscriber ID with sender name Orsus. |
| [Twilio SMS](https://www.twilio.com/docs/messaging/api/message-resource) | SMS-capable sender number | Use the account SID and Auth Token. Enter both numbers in E.164 format. Obtain consent and account for per-segment fees. |

LINE, WhatsApp Business, Viber and Twilio SMS are metered connections. Free-only mode blocks them. Other providers may require their own subscriptions. Bearer tokens require manual renewal. Use HTTPS for self-hosted servers. The adapters support text only, with no inbound subscriptions or personal chat archive access. Tests use local protocol responses without live accounts.
