---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-04-environment-change-failed

[English](2026-12-04-environment-change-failed.md) | 中文

## 概述

为持久化的 `environment/changed` 事件新增原因 `failed`，在旧环境已释放而新环境无法获取时记录。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-04-environment-change-failed
baseline: false
changes:
  - root: "event:environment/changed"
    previous: "2026-12-03-environment-binding-events"
    after: "e2631a577c48f3aff6573c4e8f09f4e611b9b2d67cad6b10499b2575fe1dd534"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效，因为此前没有写入方产生 `failed`。当前版本的读取方把该事件折叠进环境绑定投影，其中 `failed` 表示没有环境支撑该会话。校验原因字段的旧读取方会拒绝该记录，而不会把它当作其他原因读取，因此没有读取方会不安全地解释该值。本变更中的写入方只在旧绑定已消失之后记录该值，因此日志不会声称代理并未持有的环境。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/environment/tests/binding.spec.ts：获取失败的用例记录原因 failed，并投影出 current 为空且 failed 为真的绑定状态。

<a id="dev-note"></a>
## 开发备注

无。
