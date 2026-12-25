---
kind: upgrade-guide
description: "自动化 webhook 需要属于某个空间的密钥，对外操作只在成员明确同意时获批，已保存的规则使用新的格式版本。"
---

# 自动化 webhook 需要空间密钥，对外操作由成员批准

[English](guide.md) | 中文

## 变更

- 未配置密钥时，`POST /api/automations/webhooks/<hook>` 与 `POST /api/automations/onebot` 返回 401。此前会接受任何请求。
- `@moonweaveai/orsus-experimental-automations` 的 `webhookSecret` 设置改为 `webhookSecrets`，即一组 `space` 与 `secret`，密钥至少 16 个字符。请求只能到达其密钥所属空间的规则；`scopePage` 在该空间之外时返回 403。`webhookSecret` 非空时插件不再加载。
- 通过 `createAutomation`、`updateAutomation`、`createSchedule`、`updateSchedule` 或复制动作保存的规则，只有成员发送 `approveExternal: true` 时才批准其对外操作。此前省略该值即视为批准。智能体编写的规则不会以这种方式获批，其对外操作在收件箱中等待。
- 规则现在可以由已连接应用的变更触发、判断事件取值、调用已连接应用。`automation_rule` 与 `automation_run` 存储域升为版本 3，更早的版本无法读取。版本 1 和 2 的数据在启动时升级。

## 迁移

1. 将 `webhookSecret` 改为 `webhookSecrets: [{ space: <空间 id>, secret: <值> }]`，并让每个发送方使用目标空间的密钥，放在 `X-Orsus-Webhook-Secret` 中或作为 Bearer 令牌。
2. 依赖“省略即批准”的 API 客户端，对成员的规则改为发送 `approveExternal: true`。
3. 如果可能退回更早的版本，升级前先备份 Host 数据。
4. 确认方法：带密钥发送一个请求，检查响应列出了该空间规则的运行。
