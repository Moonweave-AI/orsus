---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-04-user-model-message-source

[English](2026-12-04-user-model-message-source.md) | 中文

## 概述

新增 user_model 消息来源类型，用于标记从用户模型注入的个性化上下文。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-04-user-model-message-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-03-skill-source-trust"
    after: "9f4249a22e9a1f7112a55a765ae52d744a6b5555ee8fba71553823a0f3b3251b"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-03-skill-source-trust"
    after: "53a76e3a77e55c5b20f1888691469b36a9ecbe3a6b503e1845bd25f43aec7163"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-03-skill-source-trust"
    after: "045872e0c15b27e9cdad9aa89ec968bdcde6b155028deb2e49c3728e31f37737"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-03-skill-source-trust"
    after: "42dc4edc950bf67c5d057faa8733264af76a9fe18b98c52d7ff5ef4f02f9ce80"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

这是仅用于归因的来源类型。不认识 user_model 的读取方保留消息内容，并像处理所有可合并扩展的来源一样把它当作未知类型。已有日志不含此来源，只有用户模型插件会写入。Session 格式版本不变。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/user-model：注入测试找到来源类型为 user_model 的 user/message 事件，其文本等于注入的文本。

<a id="dev-note"></a>
## 开发备注

无。
