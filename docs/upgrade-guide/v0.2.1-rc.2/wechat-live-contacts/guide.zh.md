---
kind: upgrade-guide
description: 实时读取微信会话、好友与群聊，并调整 list_conversations 的返回结构。
---

# 实时读取微信会话、好友与群聊

[English](guide.md) | 中文

## 变更

微信读取现在还会上报通讯录：好友、群聊、公众号与陌生人，每个群的群主、群公告与成员，以及每位成员的群昵称。原生服务新增 `list_contacts`、`get_group`、`recent_conversations` 与 `get_change_marker`，每条消息项都带有 `fromSelf`。群消息会去掉原生的发送者前缀行，引用回复、链接和其它卡片保留其可见文本。存储结构升到第 7 版，新增通讯录副本与会话索引；旧版服务会拒绝升级后的存储，因此激活前请先备份。

已配置的来源会在两次扫描之间检查文件，一旦消息、通讯录或群聊数据库发生变化就立即再次扫描，因此新消息、新好友和群聊改动无需等待下一个间隔即可出现。新连接来源的扫描间隔现在默认为 30 秒，因为变化会驱动扫描。`wechatSources[].watchIntervalMs` 设置某个来源的检查间隔；`wechatOnboarding.watchIntervalMs`、`wechatOnboarding.intervalMs` 与 `wechatOnboarding.media` 设置通过本地发现添加的来源的检查间隔、扫描间隔与解码媒体上限。无法读取部分数据库的扫描会上报 `locked_databases` 而不是失败；当前名称下没有密钥时，来源会读取以产品旧名称保存的密钥。

`messages_list_conversations` 工具结果有所变化：每个会话现在带有 `name`、`kind`、`memberCount` 与 `lastMessage`，不再是 `messageCount` 与 `lastMessageAt`，会话按最近活跃顺序返回。新增两个只读工具：`messages_list_contacts` 列出好友、群聊与公众号，`messages_group` 返回某个群及其成员。消息 API 新增 `wechatConversations`、`wechatMessages`、`wechatContacts`、`wechatGroup`、`wechatImage` 与 `wechatFollow` 变更流，以及设置字段 `changeIntervalMs`、`imageMaxBytes` 与 `automationMaxMessages`。本地发现现在也会搜索固定的 Windows 与 Linux 微信位置；只有打包的 macOS 桌面端自带经校验的读取器，因此 Windows 与 Linux 在配置经校验的读取器之前会上报运行时缺失。

## 迁移

1. 一并升级原生服务与微信读取器；读取器发送通讯录与 `fromSelf`，服务存储第 7 版结构。激活前请私下备份消息存储，因为旧版服务会拒绝它。
2. 将对 `messages_list_conversations` 字段 `messageCount` 与 `lastMessageAt` 的直接使用替换为 `lastMessage` 与 `memberCount`。读取已捕获消息的自动化继续可用；桥接现在会按从旧到新的顺序转发每条新消息，上限为 `automationMaxMessages`。
3. 保持 `wechatSources[].watchIntervalMs` 未设置以维持仅按间隔扫描，或设置它以在两次扫描之间检查变化。通过微信设置页添加的新来源，其间隔与媒体上限取自 `wechatOnboarding`。
