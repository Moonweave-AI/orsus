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

没有安装记录的日志不变，因此新读取方可读取全部既有记录。该事件是标记为 ignorable 的审计条目：没有模型请求读取它，请求显示的工具集由请求头和工具新增的开发者消息记录。不认识该类型的旧读取方会跳过它。恢复时没有任何机制重放该事件，因为 Agent 的组合覆盖层只存在于内存；恢复后的会话只有在新的获批请求再次校验包的内容固定值之后，才重新拥有已安装的工具。SESSION_FORMAT_VERSION 不提升。

<a id="verification"></a>
## 验证

./node_modules/.bin/vitest run packages/experimental/capability-catalog --maxWorkers=2：测试套件通过，包括经由真实审批服务和插件管理器记录该事件的集成测试，以及以 ignorable 标记记录该事件的快照用例 capability-find-request-approve-use。

<a id="dev-note"></a>
## 开发备注

无。
