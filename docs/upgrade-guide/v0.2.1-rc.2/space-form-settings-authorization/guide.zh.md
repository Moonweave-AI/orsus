---
kind: upgrade-guide
description: "Space 已保存表单需要验证规则授权人员后才能启用提交后自动化。"
---

# Space 表单设置授权

[English](guide.md) | 中文

## 变更

已保存的表单继续按现有配置接收回复。在引入已验证的表单设置前保存的规则，需要由获授权的编辑者重新保存后才会在提交时执行。对表单视图，`space/saveView` 接受基本视图字段。表单设置通过已验证的 Space 连接写入字段选择、提交权限和规则绑定。

## 迁移

1. 以待绑定规则的当前授权人身份打开已保存表单。进入**表单设置**，选择规则并保存。
2. 如果 Client 原先通过 `space/saveView` 发送表单设置，请通过已验证的成员连接调用 `form/getEditor` 和 `form/saveSettings`。请求携带视图标识和设置，Host 记录授权人。
3. 提交一条测试回复，检查所选规则的运行记录。参见[表单视图参考](../../../../packages/experimental/client-ui-space-views/README.zh.md#form-view)。
