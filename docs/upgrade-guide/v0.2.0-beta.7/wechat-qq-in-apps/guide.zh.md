---
kind: upgrade-guide
description: "微信和 QQ 的设置从插件列表移到了微信和 QQ 的应用页面。"
---

# 到“应用”里找微信和 QQ 设置

[English](guide.md) | 中文

## 变更

过去，本机消息插件包（`@moonweaveai/orsus-experimental-messages-profile`）列在“插件 > 插件”中，OneBot Webhook 的地址和密钥也在它的页面上。现在列表不再列出这个插件包。从微信或 QQ 的应用页面打开它的设置，OneBot Webhook 设置位于 QQ 应用页面。已保存的消息设置、连接和 Webhook 密钥不变，profile 配置键也不变。

## 迁移

1. 要开启或关闭本机消息读取，或导入导出消息，打开“插件 > 应用 > 微信”（或 QQ），点击“打开设置”。插件包页面的旧地址仍然有效。
2. 要创建或更换 OneBot Webhook 密钥，打开“插件 > 应用 > QQ”。地址 `/api/automations/onebot` 不变。
3. 确认设置页面能打开，并显示此前配置的消息来源。
