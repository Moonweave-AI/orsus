---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-09-resident-extraction-source

[English](2026-11-09-resident-extraction-source.md) | 中文

## 概述

增加 resident-extraction 消息来源，用于记录片段维护输入。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-09-resident-extraction-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-07-native-context-cost-and-provider-events"
    after: "21bd0cb9e4fb673b90934a3cb200f3a010d217d7160a3151ead2927614beaa3d"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-07-native-context-cost-and-provider-events"
    after: "a2e741cb40a4389f51042c80696f20fd68e109ae334aa572620694e8cdcac095"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-07-native-context-cost-and-provider-events"
    after: "fd11f8b8e5f699c85c4241ed20096ac3d3cca873590041c060b58928f9587482"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-07-native-context-cost-and-provider-events"
    after: "dc99df9edd0ff8ab00ad271ed506ba9c9df8d5989b2d5049058b05c6f37f4472"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

事件判别字段和数据封装保持不变。旧版读取器接受用户消息和开发者消息中的非空来源类型并保留内容。新版读取器仍接受已有来源。未知来源类型不会触发提取作业，提取必须有归属常驻 Agent 的持久作业。

<a id="verification"></a>
## 验证

常驻 Agent 和 SQLite 的定向检查共通过 61 项测试。组合式 Host 重启时读取维护 Session JSONL，并按消息标识匹配已记录的输入，然后提交或核对回执。

<a id="dev-note"></a>
## 开发备注

无。
