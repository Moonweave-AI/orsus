---
kind: upgrade-guide
description: "安装自动审查包不再增加“自动审查”权限模式；设置 registerAutoPreset 后才提供。"
---

# “自动审查”模式需主动开启

[English](guide.md) | 中文

## 变更

- `@moonweaveai/orsus-experimental-auto-review` 的 `registerAutoPreset` 默认为 `false`。此前安装该包总会增加名为“自动审查”的第四种权限模式。
- 未设置时，该包只审查处于“帮我批准”模式的会话中的操作。权限选择器显示三种模式，`/permission auto` 会被拒绝。
- 以“自动审查”模式保存的会话，在开启该设置之前无法打开。

## 迁移

1. 如需保留该模式，在 profile 的 `cordis.patch.yml` 中为 `auto-review` 行设置：

   ```yaml
   - id: auto-review
     config:
       registerAutoPreset: true
   ```

2. 确认方法：打开消息框下方的权限菜单，其中列出带 `EXP` 标记的“自动审查”。
