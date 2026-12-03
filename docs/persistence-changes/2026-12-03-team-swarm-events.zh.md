---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-03-team-swarm-events

[English](2026-12-03-team-swarm-events.md) | 中文

## 概述

新增 Team 蜂群事件 team/wave、team/span、team/handoff、team/insight 和 team/state，并为 team/member roster 记录新增可选的 Org 身份字段和 model。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-team-swarm-events
baseline: false
changes:
  - root: "event:team/handoff"
    previous: null
    after: "6339386fe5d1af1449a90f164dcaf856e87ebd462d0c4a992a6bbf00cdc74a0f"
    decision: same-version
  - root: "event:team/insight"
    previous: null
    after: "38d0d9f5c2645a1a935d11e03883ca8e7c69815ee295e7fc182063b508823186"
    decision: same-version
  - root: "event:team/member"
    previous: "2026-09-11-initial"
    after: "4ef11b5e95c0d8a8dbe3170cbe891837e7618f7cc804c40555c2d75a70276930"
    decision: same-version
  - root: "event:team/span"
    previous: null
    after: "2dc01c911f09b5437b89cfa7cb32ba8fd69330153b561258ca9be361a58bc371"
    decision: same-version
  - root: "event:team/state"
    previous: null
    after: "11dfd7da49ce6b6477accb711933de33dbae2f57e1f98fa54065415a690e43ab"
    decision: same-version
  - root: "event:team/wave"
    previous: null
    after: "c987a33ca24ea2e013bcd4781bc05dabce410df494267cab08861bb76f623ce5"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

新增的根是可忽略事件，旧读取方会跳过，且不会重新解释任何现有事件。team/member 新增的字段是可选的，缺少这些字段的记录仍然有效，读取方将缺失视为没有 Org 身份。旧写入方不会写出新事件；没有蜂群记录时，Team 回放按 TeamId 选择记录，roster、任务看板和 mailbox 状态保持不变。

<a id="verification"></a>
## 验证

pnpm run verify-persistence-changes 接受已记录的变更；没有蜂群事件的日志的 Team 回放由现有 agent-team 测试覆盖。

<a id="dev-note"></a>
## 开发备注

无。
