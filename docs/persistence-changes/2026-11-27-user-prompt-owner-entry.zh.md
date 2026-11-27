---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-27-user-prompt-owner-entry

[English](2026-11-27-user-prompt-owner-entry.md) | 中文

## 概述

为用户提示消息来源新增可选的 ownerEntry 标志。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-27-user-prompt-owner-entry
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-25-duty-experiment-role-titles"
    after: "d07736d9387eb77ae03a0f9d39ba4640ea19ca82f0398e198ffbe432a1d9ea71"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-25-duty-experiment-role-titles"
    after: "eb2812712a4cf354fc2d579fd37fb7dfc13d789fde588a27ac7be92a7231d2b9"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-25-duty-experiment-role-titles"
    after: "0433df629b98048e34675db87981850d9bb06461a7d5b7f1ba822cd48671ce41"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-25-duty-experiment-role-titles"
    after: "32b06c9420ffb8254cbfcb4cbcc13902960d706efd2e24db77b52c20ff8ac0b8"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效。不认识该字段的读取方会忽略它。只有 autonomy 策略读取它，缺少它的记录按未验证输入处理，因此旧日志不会获得更多权限。仅当没有端点限制的所有者 Peer 直接调用 session/prompt 时，Session Controller 才为绑定常驻智能体的 Session 写入它。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/api/session-controller packages/experimental/autonomy：全部测试通过，包括 remote-access.host.spec.ts 中的所有者入口用例和 permissions.spec.ts 中的恢复 Session 用例。

<a id="dev-note"></a>
## 开发备注

无。
