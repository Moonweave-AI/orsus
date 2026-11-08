---
kind: upgrade-guide
description: "未指定视图时，WhatsApp Channels F2 读取频道更新。"
---

# WhatsApp Channels F2 默认读取频道更新

[English](guide.md) | 中文

## 变更

之前，未指定资源的 WhatsApp Channels F2 读取和自动采集返回关注的频道名单。现在返回频道近期更新。

## 迁移

1. 要继续采集名单，请在信息流中停用现有 WhatsApp Channels F2 订阅，选择**已关注的频道**并启用自动采集。调用方可将 `resource` 设为 `followedChannels`。
2. 在**已关注的频道**视图读取 F2，确认结果显示频道名称。选择**频道更新**可读取近期帖子。
