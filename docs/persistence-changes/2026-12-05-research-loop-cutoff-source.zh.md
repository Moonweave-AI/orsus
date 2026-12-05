---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-05-research-loop-cutoff-source

[English](2026-12-05-research-loop-cutoff-source.md) | 中文

## 概述

新增 `research-loop-cutoff` 的 `MessageSourceMap` 变体，用于 `@moonweaveai/dsh-experimental-research-loop` 通过 `agent.inject()` 注入研究战役的 `frame.asOf` 时间截断提示，而无需引入新的 Session 事件类型。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-05-research-loop-cutoff-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-04-user-model-message-source"
    after: "f0a2b694fee51bd1d3f47e77edc47701ff02488ae6891d843c6d64787e0c3ec7"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-04-user-model-message-source"
    after: "b1df2fc94c7b7a4099c6107394fd9cbce0909d05aac23f94f9597e32081f37ed"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-04-user-model-message-source"
    after: "c00320b54a10d2cbe081664615b0c8ae06f06eb7e8aa067df4056bbfc0e45138"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-04-user-model-message-source"
    after: "0bf3a8d09ba5937aa13c101ddfbd1ea55534110bacea4e43e2bce12141aaee11"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

既有 Session 日志不包含 `research-loop-cutoff` 来源条目，无需迁移即可直接读取。`MessageSourceMap` 采用可合并扩展联合，未挂载 `@moonweaveai/dsh-experimental-research-loop` 的读取方会通过文档化的默认分支安全地将未知来源辨别值视为普通注入上下文，不触发副作用也不丢弃消息正文，因此无需提升 `SESSION_FORMAT_VERSION`。

<a id="verification"></a>
## 验证

`./node_modules/.bin/vitest run packages/experimental/research-loop` 全部通过（3 个文件 6 项测试），其中 `tests/cutoff.spec.ts` 验证了 `agent.inject()` 在不新增 Session 事件类型的前提下注入激活上下文，并在超截断日期来源上触发 `CUTOFF_VIOLATION`。

<a id="dev-note"></a>
## 开发备注

无。
