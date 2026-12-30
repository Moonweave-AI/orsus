---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-30-working-directory-location

[English](2026-12-30-working-directory-location.md) | 中文

## 概述

为 `working-directory/change` 增加可选字段 `location`（`host` | `ssh` | `environment`），将 `environment/changed` 的 `previous` 改为可选，并为 `environment/changed` 增加可选的 `failure` 失败说明字段。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-30-working-directory-location
baseline: false
changes:
  - root: "event:environment/changed"
    previous: "2026-12-29-ssh-profile-owner"
    after: "ec4b9e9012a06469aef30115063842743eee7f3a122d2453cc5802d1e843efa8"
    decision: same-version
  - root: "event:working-directory/change"
    previous: "2026-09-13-working-directory"
    after: "aa22a73738c33beed2a1b90ef2d0412d19e67455809e7bd1ff48eb0fdab39952"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有日志保持有效：`working-directory/change` 缺省 `location` 时表示 `{ kind: 'host' }`，携带 `previous` 的既有 `environment/changed` 记录按原样折叠，`failure` 仅在 `reason === 'failed'` 时读取。旧版读取方会忽略可选的 `location` 与 `failure` 字段；首次远端连接失败且此前无活跃绑定时可省略 `previous`。

<a id="verification"></a>
## 验证

bash tools/spec.sh packages/session/working-directory/tests/working-directory.spec.ts（26 个测试通过）以及 packages/experimental/environment/tests/binding.spec.ts packages/experimental/environment/tests/isolation.spec.ts（49 个测试通过）。

<a id="dev-note"></a>
## 开发备注

无。
