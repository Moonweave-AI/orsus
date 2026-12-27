# 账号通讯

[English](account-communications.md) | 中文

每个连接使用配置的账号。连接检查与首个视图执行相同的读取操作。检查 RCS 连接会向 Google 查询指定收件人的设备能力，连接前请先获得查询授权。读取成功无法证明拥有发送权限。适配器不注册回调，也不消费入站消息队列。

## 文本消息

使用 `connection.list` 读取第一页。通过 `messages.send` 提交一个目标 `to` 和正文 `text`。批准前核对连接、目标和完整正文。批准只覆盖一次发送。结果不确定时先核对服务端记录再重试。回执不保证最终送达。

| 应用 | 接入条件和支持的操作 |
| --- | --- |
| [Signal](https://github.com/bbernhard/signal-cli-rest-api/blob/master/doc/EXAMPLES.md)（`signal`） | 填写已关联账号的 signal-cli-rest-api 桥接器根地址及 E.164 账号号码。可读取群组，向一个 E.164 号码或返回的 `group.*` 群 ID 发送文本。第三方桥接器需要关联账号授权。Orsus 不关联设备，也不读取并清空 Signal 接收队列。 |
| [iMessage](https://docs.bluebubbles.app/server/developer-guides/rest-api-and-webhooks)（`imessage`） | 填写已获 Mac 信息应用访问授权的 BlueBubbles 服务器根地址和密码，绑定已有的 `iMessage;-;…` 或 `iMessage;+;…` 会话 GUID。可读取近期文本，并用 AppleScript 向同一会话发送。拒绝短信和服务类型不明确的 `any` GUID。无需私有 API 扩展。 |
| [RCS 商业消息](https://developers.google.com/business-communications/rcs-business-messaging/guides/build/messages/send)（`rcs`） | 使用有 RCS Business Messaging 权限的 OAuth 令牌、已批准的交易类代理 ID 和一个已同意接收的 E.164 号码。测试代理需要已登记的测试用户。可读取[设备能力](https://developers.google.com/business-communications/rcs-business-messaging/reference/rest/v1/phones/getCapabilities)，仅向指定号码发送交易类文本。该应用按量计费，仅免费模式下不可用。不会自动改发短信。 |
| [WPS 协作](https://open.wps.cn/documents/app-integration-dev/wps365/server/im/message/get-chat-message)（`wps-collaboration`） | 配置 WPS 365 应用 ID、应用密钥、应用访问令牌和单个会话 ID。授予 `app:kso.chat_message.readwrite` 权限并将机器人加入会话。仅可在该会话中读取近期文本和[发送文本](https://open.wps.cn/documents/app-integration-dev/wps365/server/im/message/single-create-msg)。客户端使用 [KSO-1 签名](https://open.wps.cn/documents/app-integration-dev/wps365/server/api-description/signature-description)。 |

优先使用主机回环地址访问桥接器。远程桥接器需启用 HTTPS，远程 Signal 还需使用带 Bearer 令牌认证的网关。BlueBubbles 将密码放在查询参数中，请让代理日志排除请求 URL。限制桥接器的公开访问。RCS 和 WPS 令牌到期后需在连接中更新。

## 腾讯会议

为 `tencent-meeting` 配置[企业自建应用](https://meeting.tencent.com/support/topic/510/)的 AppId、SdkId（如有）、SecretId、SecretKey 和已注册的企业用户 ID。为该用户授予查询及预约会议权限，并保持服务器时钟同步。

- [`meetings.list`](https://meeting.tencent.com/support/topic/524/index.html) 返回进行中和即将开始的第一页会议，不返回密码或入会链接。
- [`meetings.schedule`](https://cloud.tencent.com/document/product/1095/42417) 获批后预约一场会议。填写主题 `subject` 以及包含明确时区偏移量的起止时间 `start` 和 `end`。使用未来的整秒时间区间。不会添加受邀人。

## 可用性和验证

[Roblox 宣布 Guilded 于 2025 年底停服](https://devforum.roblox.com/t/update-on-guilded-and-communities/3966775)，因此未提供 Guilded 连接。五个适配器均使用[本地 HTTP 模拟测试](tests/account-communications.spec.ts)和虚构凭据。未连接真实账号或桥接器，未实际发送消息或预约会议。
