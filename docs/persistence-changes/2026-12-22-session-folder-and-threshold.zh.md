---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-22-session-folder-and-threshold

[English](2026-12-22-session-folder-and-threshold.md) | 中文

## 概述

新增两个记录 Session 自身选择的事件：`sandbox/writable-folder` 记录人员允许该 Session 写入的工作区外文件夹，`compaction/threshold` 记录人员选择的自动压缩阈值。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-22-session-folder-and-threshold
baseline: false
changes:
  - root: "event:compaction/threshold"
    previous: null
    after: "f8ac8e50dd3fa71cbafe329c40eead7778a4dfbd8d8f051c57f5a037cef641f8"
    decision: same-version
  - root: "event:sandbox/writable-folder"
    previous: null
    after: "e288ee0ffa58eccd75b11ea9a31b3f78e22471fa2101e0ac7d5268a513ace010"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

没有改动任何已有事件，因此已有日志仍然有效。产品写入这两个事件时都带有 `ignorable: true`，较早的读取方会跳过它们。缺少 `sandbox/writable-folder` 时，Session 只能写入自己的工作区；缺少 `compaction/threshold` 时，使用后端策略。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/sandbox/sandbox-policy/tests/writable-folders.spec.ts packages/compaction/compaction-basic/tests/compaction-basic.spec.ts packages/llm/token-meter/tests/context-breakdown-projection.spec.ts packages/api/session-controller/tests/session-context.host.spec.ts：166 个测试通过。

<a id="dev-note"></a>
## 开发备注

无。
