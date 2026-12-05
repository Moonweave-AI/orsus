---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-05-heartbeat-open-agenda-counts

[English](2026-12-05-heartbeat-open-agenda-counts.md) | 中文

## 概述

为 `heartbeat/tick`（`data.agenda`）上的 `AgendaCounts` 增加 `readonly [customClass: string]: number | undefined` 索引签名，使通过 `ctx.heartbeat.registerAgendaClass` 或 `Config.customAgendaClasses` 注册的自定义议程类别能与五个内置计数（`check`、`prepare`、`maintain`、`learn`、`watch`）一同记录。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-05-heartbeat-open-agenda-counts
baseline: false
changes:
  - root: "event:heartbeat/tick"
    previous: "2026-12-04-heartbeat-tick-event"
    after: "84409b61e599cd2d3514c1967ccb65dde0b3d5cc8d63f0b164b103ea436b664a"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

新读取方读取旧记录时仍看到五个必填的内置数值属性，并将缺失的自定义键视为 undefined。旧读取方读取新记录时会忽略 `data.agenda` 上额外的字符串键数值属性，因为五个内置键仍保持必填数值且语义不变，同时 `heartbeat/tick` 属于实验性可忽略审计事件。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/heartbeat/tests/：6 个文件、64 个测试全部通过（包含自定义议程类别注册、派发与 tick 计数测试）。

<a id="dev-note"></a>
## 开发备注

无。
