---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-03-chat-trust-and-memory-recall-source

[English](2026-12-03-chat-trust-and-memory-recall-source.md) | 中文

## 概述

为 chat 消息来源新增可选的 trust 字段，并为召回到空闲常驻线程的记忆新增 memory-recall 消息来源。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-chat-trust-and-memory-recall-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-29-inbox-decision-and-approval-source"
    after: "1e4984944cc1a8d1bdb482f948cb1c852be9913f6e9a4ec4c0fd6dcf9bb294d8"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-29-inbox-decision-and-approval-source"
    after: "5dce1cb97141f3b56b33a9a297ea0caa50b2073b2c2575e68fa433baae968adb"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-29-inbox-decision-and-approval-source"
    after: "5b1eb4d922d0bc9b5baefe00236d654abacee427c065ecdd944f2d3f4fe37d4c"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-29-inbox-decision-and-approval-source"
    after: "d8582649301a37bced04da15e560ff29130a954c71bada12ac1ef20cc87716c1"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

MessageSourceMap 可通过合并扩展，消费者会跳过未知 kind。旧读取方把未知的 memory-recall 来源归类为不可信输入，从不视为所有者输入，因此会安全地拒绝。新读取方把缺少 trust 的 chat 来源视为不可信，比之前更严格，无需改写已有日志；常驻输入信任投影的状态版本升至 6，缓存的投影会从日志重新计算。此前写入的召回记忆仍为不带所有者条目的 user 来源，两种读取方都已将其归类为不可信。保持同一版本是安全的，因为没有任何读取方会把这两项改动解读为比写入方意图更可信。

<a id="verification"></a>
## 验证

./node_modules/.bin/vitest run packages/experimental/duty packages/experimental/space-chat packages/experimental/autonomy packages/experimental/memory packages/experimental/memory-sqlite packages/experimental/tool-memory packages/experimental/human-inbox：71 个文件、1092 个测试通过。

<a id="dev-note"></a>
## 开发备注

无。
