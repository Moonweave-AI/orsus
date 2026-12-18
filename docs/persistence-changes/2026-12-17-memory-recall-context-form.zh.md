---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-17-memory-recall-context-form

[English](2026-12-17-memory-recall-context-form.md) | 中文

## 概述

允许 `memory-recall` 消息来源声明上下文形式，使每轮记忆召回作为 `snapshot` 上下文消息写入日志，召回文本作为其中一节。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-17-memory-recall-context-form
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-05-research-loop-cutoff-source"
    after: "465ef5a3bc48d48a20581cbd1dd8048a3147f7d28782dab1c308123488a4782d"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-05-research-loop-cutoff-source"
    after: "217e3dc0c002541f75b355b5cd5a685b9b36732edd28e019ca2e49cdedc9dcb3"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-05-research-loop-cutoff-source"
    after: "7aeafd462663c827459f7ad9062da7d160731ad1f9c945f8f21743a65b6e6c66"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-05-research-loop-cutoff-source"
    after: "18dd1083cd66b6fcfc7869d17a55fdc22e8ea55e8c0875aa03d8d029ef09c3b7"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有的 `memory-recall` 记录不带 `form`，在未声明形式的分支下仍然有效。新记录保留 `kind` 与 `trust`，因此 Autonomy 的输入信任分类对两者的判定相同；新增的 `form: 'snapshot'` 与 `sections` 让对话投影把该消息视为上下文，而不是新的提示词。Session 格式版本保持不变，因为 `kind` 仍标识来源，`form` 只在已发布的上下文呈现方式中选择。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/tool-memory packages/experimental/duty/tests/direct-message.spec.ts packages/experimental/autonomy/tests/permissions.spec.ts packages/experimental/autonomy/tests/adversarial/adv-06-laundering.spec.ts packages/experimental/memory-pipeline/tests/engine-settings.spec.ts packages/experimental/memory-pipeline/tests/session-flush-integration.spec.ts：14 个文件，218 个测试通过。

<a id="dev-note"></a>
## 开发备注

无。
