# Matrix 房间、JMAP 邮件和 Apprise

[English](open-messaging.md) | 中文

批准发送前，请核对连接、目标和全文。服务接受请求后，最终投递仍可能失败。未收到回执时，请先检查目标再决定是否重试。

## XMPP、IRC 和 Gitter

先用 [Matrix 客户端](https://spec.matrix.org/latest/client-server-api/) 加入一个未加密的房间，确认消息能到达目标网络。填写 Matrix 主服务器 URL、访问令牌、完整别名和内部房间 ID（例如 `!team:matrix.example.org`）。每个房间单独建立连接。XMPP 和 IRC 需要运营方已部署兼容的桥接服务，请向运营方确认实际别名。

| 服务 | Matrix 别名示例 | 发送地址 |
| --- | --- | --- |
| 通过 [Bifrost](https://github.com/matrix-org/matrix-bifrost/wiki/Address-syntax) 连接 XMPP 群聊 | `#xmpp_team_conference.example.org:matrix.example.org` 或 [`#_bifrost_team_conference.example.org:matrix.example.org`](https://joinjabber.org/tutorials/gateways/matrix/) | `team@conference.example.org` |
| 通过 [matrix-appservice-irc](https://matrix-org.github.io/matrix-appservice-irc/latest/bridged_networks) 连接 IRC | `#_oftc_#team:matrix.example.org` | `oftc/#team` |
| [Matrix 上的 Gitter](https://matrix.org/blog/2020/12/07/gitter-now-speaks-matrix/) | `#community_room:gitter.im` | `community/room` |

每次操作都核对别名解析结果和成员身份。用 `rooms.list` 获取准确地址。用 `messages.list` 读取历史记录，即使某页为空，也要把 `next` 作为下一页的 `from`，直到它为 null。仅显示有可读正文的消息。用 `messages.send` 的 `address` 和 `body` 发送纯文本。Matrix 事件 ID 表示房间已接受消息。Orsus 无法验证桥接服务是否在线或消息是否转发成功，也不直接连接 XMPP 或 IRC 服务器。

## JMAP 邮件

填写 [JMAP 服务器](https://jmap.io/spec/rfc8620/) URL 和 Bearer 令牌或 Basic 凭据。默认会话路径为 `.well-known/jmap`。服务商使用其他端点时，请填写相对路径。服务端返回的 API 必须与配置地址同源并位于配置的路径下。不支持重定向。

用 `mailboxes.list` 和 `identities.list` 分页时，以已返回的条数作为偏移量。用 `messages.list` 可按 `mailboxId` 筛选，将 `next` 作为下一页的 `offset`，直到它为 null。用 `messages.read` 和邮件 ID 读取文本，`more` 为真表示正文被截断。

[提交邮件](https://jmap.io/spec/rfc8621/) 要求主邮箱具有写入和提交权限，并设置草稿箱和已发送文件夹。调用 `messages.send` 时，请提供匹配的 `identityId` 和 `from`、一个 `to` 地址、主题和纯文本正文。提交失败可能留下草稿。如果 `submitted` 为真但 `filed` 为假，请检查已发送和草稿箱，避免重复发送。

## Apprise

使用支持 Basic 身份验证、JSON 状态和保存配置的 [Apprise API](https://github.com/caronc/apprise-api) 服务器。将配置 ID 作为密钥填写。`server.status` 检查有状态模式并报告服务是否降级，无法验证配置 ID 或收件人名单。请在服务器上核对标签对应的目标。`notifications.send` 将纯文本 `body` 发送给匹配单个 `tag` 的所有目标。标签可包含字母、数字、下划线和连字符。不支持广播标签 `all` 或任意 URL。即使请求失败，部分收件人仍可能已收到通知。
