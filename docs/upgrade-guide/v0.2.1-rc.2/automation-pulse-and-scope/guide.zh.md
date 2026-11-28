---
kind: upgrade-guide
description: "拒绝修改规则作用页面，规则新增可选的团队或频道绑定。"
---

# 固定的规则作用页面与规则绑定

[English](guide.md) | 中文

## 变更

`client-ui-goals-dashboards` 的 Host 插件不再要求 workforce 或 budget 服务。`automationsPage/save` 现在拒绝 `scopePage` 与已存储值不同的更新；此前它忽略该值并报告成功。新增 `automationsPage/disable` 方法。已存储的自动化规则可以带可选的 `binding` 字段（团队或频道）。不含本变更的版本会拒绝读取带 `binding` 的已存储规则。

受影响对象：调用自动化 Remote 方法的程序，以及绑定规则后要降级的运维人员。

## 迁移

1. 更新规则时发送已存储的 `scopePage`。如需其他作用页面，请新建规则。
2. 降级前，把每条已绑定的规则改回“不绑定”并保存。曾带绑定的规则的历史修订仍保留该字段，如果可能降级，请保留升级前的存储备份。
3. 打开自动化页面并保存一条规则，确认成功。
