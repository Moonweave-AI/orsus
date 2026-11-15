---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-14-duty-trigger-experiment

[English](2026-11-14-duty-trigger-experiment.md) | 中文

## 概述

为职责触发消息来源增加可选的试验身份。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-14-duty-trigger-experiment
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-14-resident-consolidation-source"
    after: "392eaea267a4a9765d16b92d0acbe37c8281b2ffbff9bf1690f258cae36e3d84"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-14-resident-consolidation-source"
    after: "ef409dda21253ea4ce831508d1b7c49e25569d7afb38c2fc675087816ec76718"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-14-resident-consolidation-source"
    after: "4fd8ed5c6f4509246116ebce71abd2f991270e93093ce5d493dc68cd64494e32"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-14-resident-consolidation-source"
    after: "31dcc32a8db5eef13301b0e36d5d96e10fde81ec249141ab004e30b4b7089615"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有的职责触发消息省略 experiment，仍然有效。当前读取方在该字段缺失时渲染现行章程。来源种类不变。较旧的读取方保留该消息并忽略这个可选字段。消费该消息的回合也会保存已渲染的 resident:identity 文本。新的试验分配行包含 appliedAt。省略 appliedAt 的行仍可解析，读取方使用 at。新的分配行还会存储该触发所应用的常驻成员身份字段。省略这些字段的行仍可解析；回放这样的分配会被拒绝，而不是退回到现行章程。experiment 域保持版本 1。

<a id="verification"></a>
## 验证

pnpm exec vitest run --coverage --coverage.include=packages/experimental/duty/src/**/*.ts --coverage.include=packages/experimental/resident/src/**/*.ts --coverage.include=packages/experimental/workforce/src/**/*.ts packages/experimental/duty packages/experimental/resident packages/experimental/workforce：53 个文件、997 个测试通过，语句、分支、函数和行覆盖率均为 100%。

<a id="dev-note"></a>
## 开发备注

无。
