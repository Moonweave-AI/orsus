---
kind: upgrade-guide
description: "首页组件移除新手引导属性，引导可通过侧边栏清单打开。"
---

# 从「开始使用」打开首页新手引导

[English](guide.md) | 中文

## 变更

`@moonweaveai/orsus-experimental-client-ui-home-inbox/client` 的首页组件此前通过 `onOpenTour` 和 `useTourStatus` 显示欢迎卡片并启动新手引导。现在，该包将引导入口注册到侧边栏的「开始使用」清单中。引导由用户主动打开。

## 迁移

1. 在直接渲染 `Home` 的位置移除 `onOpenTour` 和 `useTourStatus`。如需提供新手引导，请将首页插件挂载到渲染 `sidebar.onboarding` 和 `shell.overlay` 的应用外壳。[包文档](../../../../packages/experimental/client-ui-home-inbox/README.zh.md)
2. 更新首次运行的自动化流程，使其打开侧边栏清单并选择「开始新手引导」。确认首页打开时显示紧凑的「开始使用」入口，且选择引导后会打开引导窗口。
