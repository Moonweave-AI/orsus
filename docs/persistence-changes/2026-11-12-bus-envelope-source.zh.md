---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-12-bus-envelope-source

[English](2026-11-12-bus-envelope-source.md) | 中文

## 概述

新增 bus_envelope 消息来源，用于把智能体总线信封投递到常驻线程。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-12-bus-envelope-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-10-duty-triage-source"
    after: "1e7c63977b6a79f8c3ae4450ab1dda0b567ad4b0f858a3406586aa4f3e343eb2"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-10-duty-triage-source"
    after: "8ee0021e6a179458308eea9d3c8c858207d9e612222921b41e8c622b83672c99"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-10-duty-triage-source"
    after: "64d0ed1dc7ffcaa963034f255889b4f0d5adf6652317da35ec827cf72692c12a"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-10-duty-triage-source"
    after: "643640cc3414ca7c97b77b7ef24c0f11ece419dd1d2fa482ab62bc8f09d69d17"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

事件判别式和载荷信封保持不变。MessageSource 是可合并扩展的联合，消费方对未知种类落到文档中的默认分支，因此较旧的读取方会保留带此来源的消息内容。新的读取方仍然接受已有的每一种来源。读取方不根据此来源判断信任或出处。服务填写 hop 和 causedBy；它们不是消息来源的字段。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/agent-bus packages/experimental/tool-agent-bus --coverage：4 个文件、23 个测试通过，新 src 文件的语句、分支、函数和行覆盖率均为 100%。

<a id="dev-note"></a>
## 开发备注

无。
