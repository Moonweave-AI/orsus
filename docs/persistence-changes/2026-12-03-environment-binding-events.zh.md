---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-03-environment-binding-events

[English](2026-12-03-environment-binding-events.md) | 中文

## 概述

新增 environment/bound 与 environment/changed 两个 Session 事件，记录 Agent 的工具运行于哪个环境。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-environment-binding-events
baseline: false
changes:
  - root: "event:environment/bound"
    previous: null
    after: "e4c7a4c5912554f9e4582961bfd75706c8e81050170ffb993c8f7075e5cc82d7"
    decision: same-version
  - root: "event:environment/changed"
    previous: null
    after: "28fd22f54aede0fa83908b1ce67cd075ef4d96d83a9347f8fb863b28250bd6d9"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

未绑定环境的日志不变，新读取方可读取全部已有记录。这两个事件为读取必需，不带 ignorable 标记，因为这些事实决定模型工具运行于哪个世界。旧读取方遇到任一类型时，该类型不在其已知事件词表内；validateStoredEvents 会在采纳任何事件之前以 SessionFormatUnsupportedError 拒绝该日志，因此不会执行、修改，也不会被当作损坏恢复而截断。从未绑定环境的 Session 仍可被旧读取方读取。

<a id="verification"></a>
## 验证

./node_modules/.bin/vitest run packages/experimental/environment packages/core/session --maxWorkers=2：60 个文件、1175 个测试通过。对未知且非 ignorable 事件类型的拒绝由 packages/session/session-persistence/tests/storage-contract.spec.ts 覆盖。

<a id="dev-note"></a>
## 开发备注

无。
