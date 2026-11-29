---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-28-turn-end-step-cap-effect-kind

[English](2026-11-28-turn-end-step-cap-effect-kind.md) | 中文

## 概述

新增 blocked 轮次结束代码、step-cap 轮次结束原因，以及可选的工具结果效果类型。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-28-turn-end-step-cap-effect-kind
baseline: false
changes:
  - root: "event:tool/result"
    previous: "2026-09-16-session-format-v4"
    after: "a641adca5a3164ad8cad3421dcd45fcb1ef80787418303d5dc2a0285a7c45d85"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-09-16-session-format-v4"
    after: "a28c9de5a45c0477cf8be31aa2eb9298f5107bffba5b1a748f905a8e1823814e"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有日志仍然有效：code 和 effectKind 为可选字段，新原因是判别值的新增。旧读取方把未知的轮次结束原因视为已停止的轮次，并忽略 effectKind。写入方仅在相应功能运行时记录新值。

<a id="verification"></a>
## 验证

vitest run packages/core/agent-loop/tests/step-cap.spec.ts、packages/core/agent-loop/tests/ephemeral.spec.ts 以及 token-meter、acp 和 subagent-dsh-sdk 的测试：通过。

<a id="dev-note"></a>
## 开发备注

无。
