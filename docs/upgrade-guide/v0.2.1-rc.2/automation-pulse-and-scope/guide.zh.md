---
kind: upgrade-guide
description: "仪表盘实时指标以自动化健康度和智能体负载替换开销，拒绝修改规则作用页面，规则新增可选的团队或频道绑定。"
---

# 仪表盘实时指标、固定的规则作用页面与规则绑定

[English](guide.md) | 中文

## 变更

`dashboardPage/pulse` 响应移除 `spend`，新增 `automations` 和 `load`，其下钻记录在外壳侧边预览中打开。`client-ui-goals-dashboards` 的 Host 插件不再要求 workforce 或 budget 服务。`automationsPage/save` 现在拒绝 `scopePage` 与已存储值不同的更新；此前它忽略该值并报告成功。新增 `automationsPage/disable` 方法。已存储的自动化规则可以带可选的 `binding` 字段（团队或频道）。不含本变更的版本会拒绝读取带 `binding` 的已存储规则。

受影响对象：调用这些 Remote 方法的程序，以及绑定规则后要降级的运维人员。

## 迁移

1. 从实时指标响应中读取 `automations` 和 `load`，不再读取 `spend`。预算数据仍在所属的预算页面上。
2. 更新规则时发送已存储的 `scopePage`。如需其他作用页面，请新建规则。
3. 降级前，把每条已绑定的规则改回“不绑定”并保存。曾带绑定的规则的历史修订仍保留该字段，如果可能降级，请保留升级前的存储备份。
4. 打开仪表盘和自动化页面确认：四项实时指标可以加载，保存规则成功。
