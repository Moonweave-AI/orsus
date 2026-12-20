---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-19-z01-event-unions

[English](2026-12-19-z01-event-unions.md) | 中文

## 概述

确认当前会话格式上的三项联合类型变更：在 `approval/decided` 的 `ApprovalDecisionSource` 中新增 `'inline'`，在 `hook/invoked` 的 `HookDialect` 中新增 `'agent-plugins-1.1.0'`，以及在退役 `memory-sqlite` 时移除 `MessageSourceMap` 中的 `resident-consolidation` 声明（影响 `agent/inbox/spliced`、`developer/message`、`user/message` 与 `session/title-llm-request`）。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-19-z01-event-unions
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-17-memory-recall-context-form"
    after: "719fd58c0d0eb2e8d6bdd0a83cdff4368aa07f2da750ebe486196dcacba2af05"
    decision: same-version
  - root: "event:approval/decided"
    previous: "2026-12-15-w1-screen-and-takeover-events"
    after: "126ba1d8f384452a76d11bf52f8de0b3d0e1a7e0761be19491757acc3bfd2870"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-17-memory-recall-context-form"
    after: "acc7ae88778e9c1a2f54bb3b31f7e4ac8f642107327a78f71aa68be1ec3e3167"
    decision: same-version
  - root: "event:hook/invoked"
    previous: "2026-09-11-initial"
    after: "e3c5bd2afdcf7ec6c2c618e6618a5ab7e948979b513a34aa7c17e924b5a8840d"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-17-memory-recall-context-form"
    after: "5f84cec31aac06e5c9b75cac4184500c5f2193c3cf7dbd4471dc8af97f893624"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-17-memory-recall-context-form"
    after: "80753ca352d7022734e54cd049b7c014d0069d3bae0e4bf38a76e57fdcfdba6a"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

在 `SESSION_FORMAT_VERSION` 4 下兼容，无需迁移已提交的 v0-v4 会话日志。`approval/decided.data.source` 上的 `'inline'` 与 `hook/invoked.data.dialect` 上的 `'agent-plugins-1.1.0'` 均为增量区分联合变体；既有日志不含这些取值，不针对它们分支的读取方仍可保留合法的结构字段。`MessageSourceMap` 支持声明合并扩展，`packages/client/ui-chat/src/client/conversation-nodes/event-projection.ts` 与 `packages/client/ui-trajectory/src/client/trajectory-event-projection.ts` 会对未知来源类型回退保留其持久化 kind 标签，且 `packages/experimental/resident/src/context.ts` 继续安全缩窄 `resident-consolidation` 字符串，因此历史会话日志仍可安全读取。

<a id="verification"></a>
## 验证

运行 `VITEST_MAX_THREADS=2 ./node_modules/.bin/vitest run packages/interaction/user-approval/tests packages/experimental/hook-protocol/tests packages/experimental/resident/tests/maintenance.spec.ts`（10 个测试文件、139 项测试通过：`hook-protocol` 83/83，含 `events.spec.ts` 11/11 与 `portable.spec.ts` 3/3；`user-approval` 49/49；`resident/tests/maintenance.spec.ts` 7/7）。同时对照 `docs/persistence-schema.json` 核对了 `packages/interaction/user-approval/src/types.ts`、`packages/experimental/hook-protocol/src/types.ts` 与 `packages/experimental/resident/src/context.ts`。

<a id="dev-note"></a>
## 开发备注

无。
