---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-28-automation-permission-and-limit

[English](2026-12-28-automation-permission-and-limit.md) | 中文

## 概述

在触发任务的首条消息中记录两项事实：用户为自动化规则选择的权限，以及整次运行的 token 上限。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-28-automation-permission-and-limit
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-26-cli-workers-and-work-sessions"
    after: "dd90d72cca86efefa1c5df55970cdbd2d274f582b5f7186a183e43ca055d1e1f"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-26-cli-workers-and-work-sessions"
    after: "a447f63d64d3a4034469b59eb89787d81a80adf5b71418119ccb19db85c036f9"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-26-cli-workers-and-work-sessions"
    after: "0abfa5bad14a5dafb0cd32ba35554ecc0c7c0595a0da2e8e0170c36cba8b8866"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-26-cli-workers-and-work-sessions"
    after: "f5c51943db01b8dad5d413c7eab9ad1f054bea57cbad4a75a9a8af6035ae43e9"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

格式版本保持不变。已有记录没有这两个属性，仍然有效：任务照旧遵循职责级别和准入时开立的预算。旧版本读取新日志时会忽略这两个未知属性，并采用自己的职责级别；它允许的范围只会小于所选权限，不会更大。上限写入日志后，重启的 Host 会继续为同一次运行计数。没有任何已存字段改变含义。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/duty/tests packages/experimental/autonomy/tests packages/experimental/automations/tests：测试覆盖带有和不带有权限与上限的触发消息、运行中途重启，以及达到上限的运行。

<a id="dev-note"></a>
## 开发备注

无。
