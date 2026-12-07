---
kind: upgrade-guide
description: "实验性信号包、其页面与 Remote 方法，以及创建信号引用和信号触发器的途径均已移除。"
---

# 信号功能已移除

[English](guide.md) | 中文

## 变更

`@moonweaveai/cantilune-experimental-signals` 连同 `ctx.signals` 和 `ctx.replans` 一起移除，因此引用它的配置行无法加载。组织系统组合包不再挂载它。现在没有任何组件接收信号、把信号路由给监视职责，或提交重新规划提案。

Web 信号雷达及其 `signalsPage/*` Remote 方法、首页的信号指标和区块、仪表盘实时指标中的信号项，以及目标页的信号风险计数均已移除。目标与仪表盘插件忽略遗留的 `signals` 或 `storySampleLimit` 键。

仪表盘写入拒绝 `signal-radar` 卡片。读取接受含有该卡片的已存储修订，并略去这张卡片。修订正文和历史（包括恢复出的修订）保持原样。下一次保存的修订不含该卡片。

`bus_send` 的 refs 只接受 `task` 和 `page`，Space 聊天拒绝发送者提供的 `signal` 引用。已存储的消息、总线信封和 `signal` 类型的职责触发器仍可读取。没有组件向这些触发器投递信号事件。

Web 编辑器不再创建 `signal` 自动化触发器。含有此触发器的已存储规则显示为未运行，其触发字段只读；改选其他触发器后编辑器才会保存它。引擎仍接受该类型，并匹配自定义 `ingest` 调用方提供的事件。

存储域 `signal`、`signal_story`、`replan_proposal` 和 `signal_radar_preferences` 不再被打开。升级过程既不读取也不删除它们。

## 迁移

1. 删除所有引用 `@moonweaveai/cantilune-experimental-signals` 的 `cordis.yml`、patch 或 overlay 行。从目标与仪表盘插件行中删除 `signals` 和 `storySampleLimit` 键。本地配置只需 `spaceId: $local`。
2. 删除使用 `ctx.signals`、`ctx.replans`、该包导出或 `signalsPage/*` 的代码。
3. 替换或删除等待信号的自动化规则和职责触发器。
4. 如需保留记录，请备份 Host 存储后端中的这四个存储域。是否删除由你自行决定。
5. 确认配置能够启动，首页和仪表盘打开后不含信号内容，原先带雷达卡片的已存储仪表盘仍显示其他卡片。
