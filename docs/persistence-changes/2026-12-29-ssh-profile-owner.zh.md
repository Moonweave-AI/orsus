---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-29-ssh-profile-owner

[English](2026-12-29-ssh-profile-owner.md) | 中文

## 概述

在 `environment/bound` 与 `environment/changed` 事件的 `EnvironmentOwner` 联合类型中新增 `ssh-profile` 所有者变体。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-29-ssh-profile-owner
baseline: false
changes:
  - root: "event:environment/bound"
    previous: "2026-12-27-environment-notice"
    after: "32e3c050651e6a830e1dda3c8c75d4898edae4e8db21ba0088d3cbba1a643403"
    decision: same-version
  - root: "event:environment/changed"
    previous: "2026-12-27-environment-notice"
    after: "5e202e67873ecfff2b9a548ea85c76bf5dff4a4ef5871022c5c1741bf5d16383"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

包含 `session`、`agent`、`role` 或 `user` 所有者的既有会话记录无需迁移即可继续读取。读取端按 `owner.kind` 判别标签分派；旧版读取器遇到新增的 `ssh-profile` 变体时可安全按不匹配处理，不会破坏会话回放。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/environment/tests/environment.spec.ts packages/experimental/environment/tests/binding.spec.ts：全部测试通过。

<a id="dev-note"></a>
## 开发备注

无。
