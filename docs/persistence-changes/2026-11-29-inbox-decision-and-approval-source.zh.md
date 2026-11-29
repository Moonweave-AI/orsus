---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-29-inbox-decision-and-approval-source

[English](2026-11-29-inbox-decision-and-approval-source.md) | 中文

## 概述

新增仅用于归属的消息来源类型 inbox_decision，用于把人类对已决定收件箱条目的备注送入作者的常驻线程；并为 approval/decided 新增可选字段 by 与 source，记录由谁或由什么作出了审批决定。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-29-inbox-decision-and-approval-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-27-user-prompt-owner-entry"
    after: "89286724bed4df2e04c03da03eefa94820f86667de24993f9ed2a28892a8a7dd"
    decision: same-version
  - root: "event:approval/decided"
    previous: "2026-09-11-initial"
    after: "59845d7e2d196972c57ac621cb207501ba7c4624496ddb2b434c4cc68cbdbf9e"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-27-user-prompt-owner-entry"
    after: "7f64542c9f0eabcb07a547443ba94d9792fd2cd651a9ad32ec0da74ada059fab"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-27-user-prompt-owner-entry"
    after: "85da35cbf6cc4e5a779ebb98876e78c2d82c7b2eef9a0a8280836867b9766fc0"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-27-user-prompt-owner-entry"
    after: "f5c1729f081fa4e6bb9d673446a65b62e0f35c8025f49aad654000d7c29d5a2b"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效：新的来源类型只是联合类型新增成员，两个审批字段均为可选。不认识该类型的读取方会把消息当作未知归属保留，不会解释它；早于审批字段的读取方会忽略这两个字段。收件箱写入 inbox_decision，审批应答方只在知道决定者时才写入 by 与 source。缺少 source 不代表由许可或人类作出决定。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/human-inbox packages/interaction/user-approval packages/experimental/autonomy：测试通过，包含经 agent.inject 投递备注以及来源为许可的审批记录。

<a id="dev-note"></a>
## 开发备注

无。
