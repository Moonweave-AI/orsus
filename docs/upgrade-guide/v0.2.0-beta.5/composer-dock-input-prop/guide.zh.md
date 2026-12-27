---
kind: upgrade-guide
description: "输入框停靠区的条目不再通过 `input` 属性接收草稿状态。"
---

# 停靠区条目改用 `useInput` 读取草稿

[English](guide.md) | 中文

## 变更

注册到 `conversation.input.dock` 插槽的客户端插件原先通过属性收到 `session` 和 `input`，因此每按一次键，所有停靠区条目都会重新渲染。现在 `InputZone` 只包含 `session`。

## 迁移

1. 在 `conversation.input.dock` 条目中，把 `props.input` 换成 `props.useInput(selector)`，只选取条目要显示的字段，例如 `props.useInput(input => input.queue)`。
2. 在消息框中输入以验证：没有选取草稿的条目不会再次渲染。
