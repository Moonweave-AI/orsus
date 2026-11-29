---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-28-workspace-restore-point-events

[English](2026-11-28-workspace-restore-point-events.md) | 中文

## 概述

新增可忽略的、只写日志的 workspace/restore-point 与 workspace/restored 事件，分别记录可还原的工作区状态和一次还原的审计。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-28-workspace-restore-point-events
baseline: false
changes:
  - root: "event:workspace/restore-point"
    previous: null
    after: "10fa657628c0fb12a2b508bcfabaef3c9e9922f09364d75ea90280326fbff8be"
    decision: same-version
  - root: "event:workspace/restored"
    previous: null
    after: "c38f5f2edb9a73272002c534b0a41943b486cb8f8a2b432e8552bdddc533c448"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

同一 Session 格式版本中新增两个根，二者都带信封的 ignorable 标记追加。已有日志不含这两个事件，仍然有效。早于它们的读取器会保留并跳过这些记录，因此携带它们的日志读取方式不变，resume 与 fork 随日志其余部分携带它们。事件只由 workspace-changes 插件与 Session Controller 的还原路径追加，从不对模型可见；还原点指向的快照留在 Host 上，因此重启后读到的还原点会被列出但不可还原。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/deliverables/workspace-changes packages/api/session-controller/tests/checkpoints.host.spec.ts：82 个测试通过，packages/deliverables/workspace-changes/src 与 packages/api/session-controller/src/checkpoints.ts 覆盖率 100%。

<a id="dev-note"></a>
## 开发备注

无。
