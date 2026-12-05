---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-04-capability-installed-event

[English](2026-12-04-capability-installed-event.md) | 中文

## 概述

新增 capability/installed 会话事件，记录人批准了哪项目录能力、安装给哪个 Agent 以及安装范围。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-04-capability-installed-event
baseline: false
changes:
  - root: "event:capability/installed"
    previous: null
    after: "8fa6475b97a4f442d7922b77101a746bb874f617a91593dbd70fe9d81522caac"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

没有安装记录的日志不变，因此新读取方可读取全部既有记录。该事件在读取时必需且不带 ignorable 标记，因为它决定 Agent 拥有哪些工具。遇到该类型的旧读取方不认识这一事件词汇；validateStoredEvents 会在采纳任何事件之前以 SessionFormatUnsupportedError 拒绝该日志，因此不会执行、修改，也不会按损坏恢复截断。从未安装能力的会话仍可被旧读取方读取。SESSION_FORMAT_VERSION 不提升。

<a id="verification"></a>
## 验证

./node_modules/.bin/vitest run packages/experimental/capability-catalog --maxWorkers=2：105 个测试通过，包括经由真实审批服务和插件管理器记录该事件的集成测试。对未知非 ignorable 事件类型的拒绝由 packages/session/session-persistence/tests/storage-contract.spec.ts 覆盖。

<a id="dev-note"></a>
## 开发备注

无。
