---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-27-environment-notice

[English](2026-12-27-environment-notice.md) | 中文

## 概述

在环境信息中新增可选的提示，用于在智能体运行第一条命令之前告知其环境的限制。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-27-environment-notice
baseline: false
changes:
  - root: "event:environment/bound"
    previous: "2026-12-15-w1-screen-and-takeover-events"
    after: "5b6bb72a4227ffd360081c3a4e4b5bd859f0ab17fc80e0dc98354f485d4a932d"
    decision: same-version
  - root: "event:environment/changed"
    previous: "2026-12-15-w1-screen-and-takeover-events"
    after: "ca8587aa41fb78d22534803c88de0aec5e3f39b95e09e7b707dbe88d3a121ffc"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

格式版本保持不变。现有记录没有该提示，仍然有效；此时运行时上下文只显示环境信息，不会多出一行。旧版本读取较新的日志时会忽略这个未知属性，并显示相同的环境信息，因此智能体只能从被拒绝命令的错误中得知该限制。已存储字段的含义均未改变。

<a id="verification"></a>
## 验证

绑定测试分别对带有和不带有该提示的环境信息进行格式化。SSH 测试连接到没有合适 Node.js 的服务器，并检查该提示说明了限制，且不包含服务器返回的文本。

<a id="dev-note"></a>
## 开发备注

无。
