---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-03-bus-envelope-trust

[English](2026-12-03-bus-envelope-trust.md) | 中文

## 概述

为 bus_envelope 消息来源增加可选的 trust 标记，由智能体总线根据发送方的污点写入。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-bus-envelope-trust
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-03-chat-trust-and-memory-recall-source"
    after: "b4ef921993a029c468d732ce4411f1a0535605ad8bd3674e162b5e5f85508203"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-03-chat-trust-and-memory-recall-source"
    after: "7844d1d1e9957f811c68a22b509fd2e92bf92ada03e38d406ed555810f4cf03a"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-03-chat-trust-and-memory-recall-source"
    after: "7612469b87e0ee66a39fbf41702aa90971b2b65d521d472a440cb1693b129fab"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-03-chat-trust-and-memory-recall-source"
    after: "f9363e884c52065f8a6344959bab959ed9f3056d7cc571df10f9ba0e18c679d4"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效，因为该字段可选，且来源 kind 已经起到区分作用。旧版本读取方会忽略未知的可选字段，继续把信封当作未标记，污点读取方将其视为不可信；新版本读取方把没有标记的记录视为不可信。该标记只会保持或提高警惕，因此两个方向都不会产生不安全的解释。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/agent-bus/tests/trust.spec.ts packages/experimental/taint/tests/adversarial/adv-12-bus.spec.ts packages/experimental/taint/tests/message-trust.spec.ts：全部测试通过。

<a id="dev-note"></a>
## 开发备注

无。
