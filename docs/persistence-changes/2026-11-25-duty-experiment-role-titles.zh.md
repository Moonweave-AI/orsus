---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-25-duty-experiment-role-titles

[English](2026-11-25-duty-experiment-role-titles.md) | 中文

## 概述

允许 duty-trigger 试验身份不带角色名或携带多个角色名。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-25-duty-experiment-role-titles
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-14-duty-trigger-experiment"
    after: "cb30d701983d135520deee7af76c01ceea0bae4291b46d9693f4d4d09b4b52df"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-14-duty-trigger-experiment"
    after: "68779bde889fcb4dd936e1e0a6cfd7b27a75a93173f7718ecdc09c7d1a3f796f"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-14-duty-trigger-experiment"
    after: "a64005af06c3dd5c205538e4fe640747c437889355554f47fc25d9c43a3d5284"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-14-duty-trigger-experiment"
    after: "6c257d6e6c7ea1c8a30b4deefee32fd6304da5efb30d0ad535f63bf5600e6232"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录保留 roleTitle，渲染出相同的身份文本。新记录在常驻智能体没有角色时省略 roleTitle，两个及以上角色使用 roleTitles。该字段仅在投递时供常驻身份上下文使用；回放使用已记录的上下文文本。更早版本读到没有 roleTitle 的新记录时，会在之后的身份上下文中渲染未定义的角色，不会获得任何访问权限。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/resident/tests/agent-model.spec.ts packages/experimental/resident/tests/context.spec.ts 通过，覆盖零个、一个、多个角色名以及排队中的试验身份。

<a id="dev-note"></a>
## 开发备注

无。
