---
kind: upgrade-guide
description: "Modal 基础组件不再接受 backdropBlur 属性，对话框遮罩不再模糊页面。"
---

# 移除 Modal 背景模糊

[English](guide.md) | 中文

## 变更

- `@moonweaveai/cantilune-client-ui-primitives` 的 `Modal` 不再接受 `backdropBlur`。任何遮罩都不模糊页面。
- 主题 token `--dsx-scrim` 在浅色和深色主题中均为 `rgb(15 23 42 / 16%)`。对话框、侧边面板和侧边预览通过 `--dsw-alias-bg-mask-1` 使用它。

## 迁移

1. 删除传给 `Modal` 的每一处 `backdropBlur` 属性。
2. 对你的 Client 包做类型检查，确认不再有 `backdropBlur` 错误。
