# 消息、通知与讨论

[English](more-messaging.md) | 中文

一个连接对应一个账号。`connection.list` 读取下表所列的账号信息或第一页内容。连接检查执行同一读取操作，无法验证发送权限。使用 `messages.send` 提交单个目标 `to` 和正文 `text`。批准前核对所选账号、目标与完整正文。平台回执仅代表受理，无法保证最终送达。请求超时后请先核对目标端再重试，以免重复发送。

| 服务与官方参考 | 读取 | 发送与限制 |
| --- | --- | --- |
| [LINE](https://developers.line.biz/en/reference/messaging-api/) | 官方账号机器人资料 | 使用 Messaging API 渠道令牌，向一个符合条件的用户、群组或聊天室 ID 推送。 |
| [Google Chat](https://developers.google.com/workspace/chat/api/reference/rest/v1/spaces.messages/create) | 已加入的空间 | 向 `spaces/ID` 发送，需要空间列表与创建消息权限。 |
| [Rocket.Chat](https://developer.rocket.chat/apidocs/send-message) | 已加入的频道 | 在自有服务器上使用个人令牌和对应用户 ID，按聊天室 ID 发送。 |
| [Webex](https://developer.webex.com/messaging/docs/api/v1/messages) | 聊天室 | 按聊天室 ID 发送，需要读取聊天室和写入消息权限。 |
| [Zoom](https://developers.zoom.us/docs/api/chat/) | 团队聊天频道 | 以用户委托权限向一个频道发送，不控制会议。 |
| [Gotify](https://gotify.net/docs/pushmsg) | 用客户端令牌读取近期通知标题 | `to` 填 `self`。应用令牌决定实际接收人，仅发送时验证。请确认两种令牌都属于预期账号。 |
| [Discourse](https://docs.discourse.org/) | 最新主题 | 以配置的论坛用户身份按主题编号回复。公开主题的读者可看到回复。 |
| [GitHub Discussions](https://docs.github.com/en/graphql/reference/discussions) | 所配置仓库的近期讨论 | 按讨论编号发表评论。请将令牌授权限制在该仓库。 |
| [KakaoTalk](https://developers.kakao.com/docs/en/kakaotalk-message/rest-api) | 当前登录用户 ID | 使用 talk_message 权限向自己发送。`to` 填应用已注册的 HTTPS 链接。 |
| [Messenger](https://developers.facebook.com/docs/messenger-platform/send-messages/) | Facebook 主页身份 | 使用主页令牌与对应主页范围内的接收人 ID，在允许的时限内回复。 |
| [WhatsApp Business](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview) | 企业发送号码 | 使用云 API 权限，在客服时限内向不含加号的国际号码发送文本。 |
| [Viber](https://developers.viber.com/docs/api/rest-bot-api/) | 机器人资料 | 商业机器人以 Orsus 为发送人名称，向已有订阅者 ID 发送。 |
| [Twilio SMS](https://www.twilio.com/docs/messaging/api/message-resource) | 可发送短信的主叫号码 | 使用账号 SID 和认证令牌。双方号码均填 E.164 格式。需事先获得同意，短信按分段计费。 |

LINE、WhatsApp Business、Viber 和 Twilio SMS 按量计费，仅免费模式会阻止连接。其他平台可能要求单独订阅。访问令牌过期后需手动更换。自托管服务器请使用 HTTPS。适配器仅支持文本，不订阅入站事件，也不读取个人聊天存档。测试使用本地协议响应，未使用真实账号。
