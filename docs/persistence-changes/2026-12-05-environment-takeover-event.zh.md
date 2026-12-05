---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-05-environment-takeover-event

[English](2026-12-05-environment-takeover-event.md) | 中文

## 概述

新增 environment/takeover 会话事件，记录人何时接管 Agent 的环境以及控制权何时交还。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-05-environment-takeover-event
baseline: false
changes:
  - root: "event:environment/takeover"
    previous: null
    after: "9c03ece443724c6403844ef98fa16d1d580c3ad8af3828ea7a063febd973b9ef"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

没有接管的日志保持不变，因此新读取方可读取全部既有记录。该事件在读取时为必需，不带 ignorable 标记，因为 returned 记录表明环境在 Agent 自身操作之外发生了变化，后续变更会在其上构建模型可见的接管摘要。遇到该类型的旧读取方不认识此事件词汇；validateStoredEvents 会在采纳任何事件之前以 SessionFormatUnsupportedError 拒绝该日志，因此不会执行、修改任何内容，也不会作为损坏恢复被截断。只有 started 记录而没有 returned 记录，表示主机在接管期间停止。从未发生接管的会话对旧读取方仍然可读。

<a id="verification"></a>
## 验证

./node_modules/.bin/vitest run packages/experimental/client-ui-environment-view/tests/takeover.host.spec.ts packages/experimental/client-ui-environment-view/tests/controller.host.spec.ts --maxWorkers=2：2 个文件，45 个测试通过。未知的非 ignorable 事件类型会被拒绝，这一点由 packages/session/session-persistence/tests/storage-contract.spec.ts 覆盖。

<a id="dev-note"></a>
## 开发备注

无。
