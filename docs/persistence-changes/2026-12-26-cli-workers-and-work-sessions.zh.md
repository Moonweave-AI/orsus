---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-26-cli-workers-and-work-sessions

[English](2026-12-26-cli-workers-and-work-sessions.md) | 中文

## 概述

用户消息或开发者消息的来源现在可以是命令行智能体（`cli-worker`：运行、智能体、任务以及发生的情况）。另新增两个事件：`session/work` 把会话与为其打开该会话的工作项关联起来；`session/grants-ended` 记录为某项作业给出的批准已随该作业结束。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-26-cli-workers-and-work-sessions
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-21-workspace-restore-notices"
    after: "640f17aa6bc61222c00fe1e9420d9253f1a21e76d16670717c16d323d3918b7d"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-21-workspace-restore-notices"
    after: "05ec2424fd7bf5774e27f706ebcf7f3d84a57283fc3ecf488605241ce3602bf3"
    decision: same-version
  - root: "event:session/grants-ended"
    previous: null
    after: "ee2d433678df21ff7c07f0d49a4676d0e640efa76a1f788903320054eee0af25"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-21-workspace-restore-notices"
    after: "f986e23adec052ff3e6bf4bb57b2c01bed0c553fcd556da2b02ab72559edb5a0"
    decision: same-version
  - root: "event:session/work"
    previous: null
    after: "e5d491bde9117fb63e183066416c2635f1258b5fb81ad6454eb12f8ead5ceed8"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-21-workspace-restore-notices"
    after: "f645a8b2b483d4354125a8873faee87ef42f5e1871ebf03e2ead339721f83bbb"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

格式版本保持不变。所有改动都只做增加：已保存的记录既不改变字段，也不改变含义。不认识来源 `cli-worker` 的读取方会显示消息文本，文本中已写明智能体和结果。`session/work` 与 `session/grants-ended` 以可忽略方式写入，因此旧版本能够打开会话并跳过它们；此时旧版本会再次请求批准，并为该工作项提供新会话，已保存的内容不会丢失。

<a id="verification"></a>
## 验证

会话投影、修复和消息测试分别读取含有和不含新记录的日志；子智能体测试在重启前后只送达一次工作结果；会话控制器测试在重启后重新找到工作项的会话。

<a id="dev-note"></a>
## 开发备注

无。
