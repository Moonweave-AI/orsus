---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-21-workspace-restore-notices

[English](2026-12-21-workspace-restore-notices.md) | 中文

## 概述

新增两种仅用于归属说明的消息来源 `checkpoint-restored` 和 `workspace-restored`，用于工作区文件恢复后发给 Agent 的通知。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-21-workspace-restore-notices
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-19-z01-event-unions"
    after: "267fe52c5446dfb84d3234b0ca9f88c67af4091e8f207c134154cef1fea18db5"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-19-z01-event-unions"
    after: "8b391edd33d2da208542aea8739212d67a5d371f40606888746793025ddc5eb0"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-19-z01-event-unions"
    after: "65011c7558e6590b40d331c3fe5c198c7ce9d467f7a93b7f794569836715dae1"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-19-z01-event-unions"
    after: "eb5b0082a2c7eb3da91688505ad7e93d97d890e30f2deb3add5e74bad7dbd672"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效。两种来源只标注一条完整保存文本的消息，因此不认识该来源的读取方仍会回放相同的模型输入。没有读取方根据这两种来源分支，恢复操作本身另有记录。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/deliverables/workspace-changes/tests/restore.spec.ts packages/experimental/workspace-comms/tests/checkpoint-restore.spec.ts packages/experimental/client-ui-session-workbench/tests/snapshots.host.spec.ts：54 个测试通过。

<a id="dev-note"></a>
## 开发备注

无。
