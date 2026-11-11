---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-10-duty-triage-source

[English](2026-11-10-duty-triage-source.md) | 中文

## 概述

新增 duty-triage 消息来源，用于常驻 agent 的每日分流轮次。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-10-duty-triage-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-10-duty-trigger-source"
    after: "862cca6b90a72871fc758c9beb75fc00b89f3cdb9d589c0451d69c4a16c03ead"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-10-duty-trigger-source"
    after: "0e569e68b8bbf7e09ca7e9e6b7fec5c33b6e011d84e508a212728d5fd62b6107"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-10-duty-trigger-source"
    after: "6a8c2464e01fc56181f67666a9dbbb393c0e43169c40da1eaac060ea808e146d"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-10-duty-trigger-source"
    after: "0f15f84d82d599658bf846ed340ae767062e97a10994ad0c2438ad09aacecb28"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

现有事件辨识字段和封装继续承载消息来源。旧读取方通过可合并扩展的 MessageSource 默认路径处理未知来源并保留消息内容。当前读取方接受既有来源，新增来源也不授予执行权限。

<a id="verification"></a>
## 验证

无密钥 duty-triage Session 回放和 TypeScript、Python SDK 投影保留已记录的请求及结构化响应。保留的分流测试记录在原 Session 上重新打开，既有事件前缀保持完整。

<a id="dev-note"></a>
## 开发备注

无。
