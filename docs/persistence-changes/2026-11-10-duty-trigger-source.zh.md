---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-10-duty-trigger-source

[English](2026-11-10-duty-trigger-source.md) | 中文

## 概述

新增 duty-trigger 消息来源，用于投递到常驻 agent duty 线程的触发消息。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-10-duty-trigger-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-09-resident-extraction-source"
    after: "574287047a754b33058bda9fc9c50708592966342a0274ee20de00253472fdcd"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-09-resident-extraction-source"
    after: "46a9baa2e0caf0d577237a8d9e0ca46ed0b354b1635bbb667a0eb3643d75c7cc"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-09-resident-extraction-source"
    after: "8922167bf5b4f43ebd8f3cad7af893937b7af2d3c7082848f230975937a1b6b5"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-09-resident-extraction-source"
    after: "88a3b3f837c8c3beea37db212dc25dd7bb596de326e895d25d24e70ba54bdd45"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

事件判别字段和载荷封装保持不变。MessageSource 是可合并扩展的联合类型，其消费方对未知 kind 回落到文档规定的默认处理，因此旧读取方会保留带此来源的消息内容。新读取方仍接受现有来源。读取方不依据来源来解释信任级别或来源。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/duty：28 个测试通过，包括通过常驻 agent 线程投递触发消息。

<a id="dev-note"></a>
## 开发备注

无。
