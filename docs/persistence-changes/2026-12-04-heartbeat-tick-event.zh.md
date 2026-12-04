---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-04-heartbeat-tick-event

[English](2026-12-04-heartbeat-tick-event.md) | 中文

## 概述

新增可忽略的 heartbeat/tick 会话事件，记录常驻智能体心跳 tick 的结束方式。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-04-heartbeat-tick-event
baseline: false
changes:
  - root: "event:heartbeat/tick"
    previous: null
    after: "ef25cfc39a5bfa8f8f5cd5ff8479508ace64ce24129c1166117040701f7eecca"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

新增带 ignorable 标记的事件类型。不认识 heartbeat/tick 的读取方会跳过它；只有心跳插件会追加该事件，因此更早的读取方不会遇到它。已有日志不含此事件。会话格式版本不变。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/heartbeat：tick 结算测试以可忽略方式追加该事件，真实组合测试在线程会话中找到它。

<a id="dev-note"></a>
## 开发备注

无。
