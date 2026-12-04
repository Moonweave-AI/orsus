---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-03-skill-source-trust

[English](2026-12-03-skill-source-trust.md) | 中文

## 概述

为 `skill-catalog` 与 `skill-invocation` 消息来源增加可选信任标记（`'internal' | 'untrusted'`），使污点机制能够标记由不可信工作区文件支撑的技能消息。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-skill-source-trust
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-03-bus-envelope-trust"
    after: "d5342b0b03635b2bde53338481266a33a0087e3eac224e01d476ca4b121471bd"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-03-bus-envelope-trust"
    after: "a6c6278ecc2db1813050ffaef2d2d5affa29d90031db14240cb422863c35c7d7"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-03-bus-envelope-trust"
    after: "0442822027b7fa780999941a65edddad38bd9059039cfee1428085dc8cecf11a"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-03-bus-envelope-trust"
    after: "47d9a611fb99c24bb4db9a1d7b4369c4708823ad0621612c41183e2483705c47"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效，因为 `trust` 为可选字段且 `source.kind` 已区分 `skill-catalog` 与 `skill-invocation`。旧版本读取方忽略未知可选字段；新版本读取方在污点投影中将 `trust: 'untrusted'` 视为不可信，并将不含 `trust` 的记录沿用既有的 `internal` 宿主上下文处理。两个方向均不产生不安全解释。

<a id="verification"></a>
## 验证

./node_modules/.bin/vitest run packages/experimental/taint/tests/adversarial/s8-1-fix3-attacks.spec.ts --maxWorkers=2：49 个测试通过。

<a id="dev-note"></a>
## 开发备注

无。
