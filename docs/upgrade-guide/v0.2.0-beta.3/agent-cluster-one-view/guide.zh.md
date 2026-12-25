---
kind: upgrade-guide
description: "智能体集群页面只有一个视图；不再导出旧工作台组件和批次定位函数。"
---

# 智能体集群的单一视图

[English](guide.md) | 中文

## 变更

智能体集群页面在一个视图中显示图、运行和详情。旧工作台及其自带的图、时间线和列表已移除。聊天中的团队面板以简单的步骤列表显示。

`@moonweaveai/orsus-experimental-client-ui-agent-team` 不再导出 `SwarmWorkbench`、`HarnessFleetView`、`SwarmTimelineBar` 及其属性类型、`requestSwarmWaveFocus`、`consumeSwarmWaveFocus`、`SwarmWaveFocusRequest`、`ALL_SWARM_VIEW_IDS` 和 `buildPreviewSwarmModel`。其 `apply` 函数变为异步，并返回用于移除插件的函数。

## 迁移

1. 将嵌入的工作台组件替换为指向智能体集群页面的链接。
2. 自行调用 `apply` 时请等待其完成，并调用返回的函数来移除插件。插件加载器已经这样处理。
