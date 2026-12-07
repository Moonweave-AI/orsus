---
kind: upgrade-guide
description: "目标页移除北极星，目标新增参与者。"
---

# 目标移除北极星并记录参与者

[English](guide.md) | 中文

## 变更

目标页不再显示或编辑北极星。`goalsPage/setNorthStar` Remote 路由、`ctx.objectives` 的 `northStar` 与 `setNorthStar` 成员，以及 `@moonweaveai/cantilune-experimental-objectives` 的 `NorthStar`、`NewNorthStar` 和 `MAX_STATEMENT_CHARS` 导出均已移除。已保存的北极星保留在 `objective` 域的 `north_stars` 表中；任何功能都不再读取或修改它。

目标可以在负责人之外列出参与者。目标插件新增的 `maxParticipantsPerObjective` 设置默认为 50。早期版本改写某个目标时，保存结果不含其参与者。

## 迁移

删除对已移除路由、服务成员和导出的调用。如需展示原来的方向，请把它写成一个目标。已存数据无需转换。若必须保留参与者列表，请勿用早期版本编辑目标。
