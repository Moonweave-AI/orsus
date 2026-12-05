---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-05-mcp-apps-call-limits

[English](2026-12-05-mcp-apps-call-limits.md) | 中文

## 概述

为 mcp-apps/call 审计事件增加拒绝代码 arguments-too-large、too-many-calls、rate-limited 与 approval-unavailable，并为合并的拒绝增加可选的 suppressed 计数。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-05-mcp-apps-call-limits
baseline: false
changes:
  - root: "event:mcp-apps/call"
    previous: "2026-12-03-mcp-apps-events"
    after: "858a30e3e164ac9b6e0750e14360d8c8ac01f5ae47728d5a7364b6edcc81e42a"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

mcp-apps/call 事件始终以 ignorable: true 追加。新读取方可读取已有记录，其代码是新联合类型的子集，且不含 suppressed 字段。旧读取方遇到带新代码或 suppressed 计数的记录时会跳过这个可忽略事件；该事件只是 MCP App 调用的审计记录，没有读取方据此重建状态，因此不会据它执行或回放任何内容。SESSION_FORMAT_VERSION 不提升。

<a id="verification"></a>
## 验证

./node_modules/.bin/vitest run packages/experimental/mcp-apps-host/tests/host.spec.ts：61 个测试通过，包括拒绝代码与合并用例。

<a id="dev-note"></a>
## 开发备注

无。
