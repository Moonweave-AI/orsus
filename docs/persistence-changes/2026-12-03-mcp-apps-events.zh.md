---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-03-mcp-apps-events

[English](2026-12-03-mcp-apps-events.md) | 中文

## 概述

新增实验性 MCP Apps host 写入的可忽略 Session 事件 mcp-apps/resource 和 mcp-apps/call。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-mcp-apps-events
baseline: false
changes:
  - root: "event:mcp-apps/call"
    previous: null
    after: "e6ebedf70f92a07050665b0c41b69d2ad6d6acbcc83075861e99d81a7dfb00e5"
    decision: same-version
  - root: "event:mcp-apps/resource"
    previous: null
    after: "2d92ec18be1006b5a4a9fcac1aede8c4a8baf181ef741923f2b28abc6395e3d0"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

两个事件均以 ignorable true 追加，旧版读取方会跳过，新版读取方读取旧 Session 时看不到它们；已有记录不变，Session 格式版本保持不变。事件只携带标识符、URI、服务器名称、附件引用、结果代码和字节数，不包含工具参数或结果。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/mcp-apps-host --maxWorkers=2：110 个测试通过，覆盖资源存储、转发调用、拒绝和 projection 折叠。

<a id="dev-note"></a>
## 开发备注

无。
