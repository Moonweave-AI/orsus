---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-15-w1-screen-and-takeover-events

[English](2026-12-15-w1-screen-and-takeover-events.md) | 中文

## 概述

新增全屏会话事件 screen/opened 与 screen/closed，新增覆盖本机、独立环境与标签页目标的 computer/takeover 并保留既有 V4 environment/takeover 的读取兼容，同时登记 s2/integration 上 approval/decided、approval/policy、environment/bound 与 environment/changed 的增量持久化字段。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-15-w1-screen-and-takeover-events
baseline: false
changes:
  - root: "event:approval/decided"
    previous: "2026-11-29-inbox-decision-and-approval-source"
    after: "afbeed2bc457ee7c8bfe1d0b0611008a149d7f6793c98167a66040708af35da1"
    decision: same-version
  - root: "event:approval/policy"
    previous: "2026-09-11-initial"
    after: "cbb22a51cf11bbf45350236bb0d0aca11cb4b478f440b3a85e3b13cd17ec252a"
    decision: same-version
  - root: "event:computer/takeover"
    previous: null
    after: "00ac0d14a08d157cc82a43a317ea2fdc312ab6f838c9fa1457fd5739dd1afd2e"
    decision: same-version
  - root: "event:environment/bound"
    previous: "2026-12-03-environment-binding-events"
    after: "c1c2dd806c33c63980ae4adcf945df24c23c1913c037ba28a0a9f9c8c8a68cac"
    decision: same-version
  - root: "event:environment/changed"
    previous: "2026-12-04-environment-change-failed"
    after: "e0a4abec1894800359068beeeac4275bbbf6a7f2f31ed649e0fee1abc4ecb462"
    decision: same-version
  - root: "event:screen/closed"
    previous: null
    after: "77dc97f8d2592d36b62a805b86ad3eb3dc3a08bdff87f2809af20142d485ce1f"
    decision: same-version
  - root: "event:screen/opened"
    previous: null
    after: "77362fa64ee15ec1b9953ca7610bf460c93a6edc6064081d23e9c291e560c838"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

所有既有 V4 会话日志均可继续直接读取且无需迁移，包括包含历史 environment/takeover 记录的日志；environment/takeover 保留在 SessionEventMap、KNOWN_SESSION_EVENT_TYPES 与 takeoverSummaryProjection 中，与 computer/takeover 共同确保混合 V4 日志准确折叠。新增的 screen/opened、screen/closed 与 computer/takeover 均为读取必需事件且不带 ignorable 标记，旧版读取器因 KNOWN_SESSION_EVENT_TYPES 不包含这些事件而抛出 SessionFormatUnsupportedError 拒绝解析，不会误读或截断屏幕操作与接管状态。增量可选字段（scope、degradedReason）及审批策略/来源联合扩展保持既有 V4 记录向后可读。

<a id="verification"></a>
## 验证

vitest run packages/experimental/client-ui-environment-view packages/sdk/client/tests/takeover-projection.spec.ts 与 pytest python/sdk/tests/test_takeover_projection.py 通过，覆盖历史 environment/takeover 与混合 environment/takeover + computer/takeover 会话折叠。

<a id="dev-note"></a>
## 开发备注

无。
