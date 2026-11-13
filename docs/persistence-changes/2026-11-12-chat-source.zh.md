---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-12-chat-source

[English](2026-11-12-chat-source.md) | 中文

## 概述

新增 chat 消息来源，用于把 space-chat 频道消息投递到常驻线程。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-12-chat-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-12-bus-envelope-source"
    after: "9c5e4ef9cb663e2330a7511104f1f47bd694ef408562d22699defd02b0bfa0f2"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-12-bus-envelope-source"
    after: "ab14341400e350ec465ba77a8280624275da022841af1d72c015dcd4be58a75d"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-12-bus-envelope-source"
    after: "67fcc3f58b36675e88825088035439acf79d96ee5d3e4ed3f00a3518e488dac3"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-12-bus-envelope-source"
    after: "3fd60eda4475642679677c3ed3f05e0fbc159890e269ff9f22aa871f1b157a9e"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

事件判别器和载荷信封保持不变。MessageSource 是可合并扩展的联合，消费方对未知 kind 走已文档化的默认路径，因此旧读取方会保留带此来源的消息内容。新读取方仍接受所有现有来源。读取方不根据此来源判断信任或起源。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/space-chat/tests/space-chat.spec.ts --coverage --coverage.include='packages/experimental/space-chat/src/**/*.ts' --coverage.reportsDirectory=packages/experimental/space-chat/coverage：40 个测试通过，新 src 文件语句、分支、函数和行覆盖率为 100%。

<a id="dev-note"></a>
## 开发备注

无。
