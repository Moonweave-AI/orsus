---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-14-resident-consolidation-source

[English](2026-11-14-resident-consolidation-source.md) | 中文

## 概述

为夜间自我摘要轮次新增 resident-consolidation 消息来源。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-14-resident-consolidation-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-12-chat-source"
    after: "e48c90595573bc9813289f17e0e16864c41a87bf3720f0456a8407f0045f148c"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-12-chat-source"
    after: "37b0309a16174dbe8aac4d243a8dc8b25fc62fb7061387d67bb5b5cae7682d3f"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-12-chat-source"
    after: "dfe04d4c22c2bd013bd08f2566079a7846e8edd05d1002b1da046109e7b5d418"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-12-chat-source"
    after: "c93faacbf54a8d66af8f0f89c068ab6f837790120d876844046e174d19686dae"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

现有事件判别符与信封承载该来源。旧读取方会越过未知的可合并扩展 MessageSource 类型并保留消息内容。当前读取方接受早先的来源类型，新来源不传递执行权限。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/memory-sqlite packages/experimental/memory packages/experimental/resident：29 个文件中的 502 个测试通过，其中包括记录 resident-consolidation 用户消息的自我摘要轮次。

<a id="dev-note"></a>
## 开发备注

无。
