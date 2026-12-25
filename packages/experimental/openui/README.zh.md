---
description: "以实时界面元素作答：面向 OpenUI Lang 的 Orsus 元素库、其系统提示段落，以及在助手消息中绘制 openui 围栏块的渲染器。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-openui

[English](README.md) | 中文

## 概述

智能体可以用数字、表格、图表、表单和按钮作答，而不只是文字。它写出语言为 `openui` 的围栏块，会话在文本仍在到达时就用当前主题的 Orsus 元素把它画出来。按钮从不自行执行：它把请求放入消息框或打开链接。复制的消息携带每个内容块的可读文本。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

### 何时选用

当回答需要比较数字、展示表格或图表、收集几个值或提供下一步时选用此包。Markdown 渲染器的 `ui` JSON 围栏块仍照常绘制。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-openui'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 是否向模型说明这些元素。关闭后，已保存的内容块仍会绘制。 |

挂载此包的配置应关闭系统提示的 `includeRichLayoutGuidance`，使模型只读到一份界面内容块的说明。

### 元素

`Stack`、`Grid`、`Card`、`Heading`、`Text`、`Stat`、`Table`、`BarChart`、`LineChart`、`AreaChart`、`ShareChart`、`Progress`、`Callout`、`Steps`、`Tabs`、`List`、`Badge`、`Image`、`Link`、`Button`、`Form`、`TextField`、`NumberField`、`Select`、`Checkbox`、`DateField`、`Slider`、`Calc`、`Checklist`。

### 用户可在屏幕上改变的内容

标签页或时段切换、表格的排序与筛选、可展开的行、由 `Calc` 跟随的滑块或数字字段、清单、图表标记（指针或方向键）和图例都立即生效，不经过模型。`Calc` 提供求和、差、积、比、最小值、最大值和舍入；不对任何文本求值。回答到达时数字递增、图表绘入各一次；已保存的回答和减弱动态效果下直接显示最终状态。

### 按钮

| 动作 | 结果 |
|---|---|
| `@ToAssistant("...")` 或无动作 | 消息连同按钮所在表单的值放入消息框，由用户发送。 |
| `@OpenUrl("...")` | 不含凭据的 `http` 或 `https` 地址按会话中其他链接的方式打开。 |
| `@Call(connection, operation, input)` | 通过 `connector_call` 运行该操作的请求放入消息框。用户发送后，操作照常请求审批。 |

<a id="understand-the-implementation"></a>
## 理解实现

**一份结构定义。** `src/schema.ts` 不依赖 React，列出每个元素、按顺序排列的参数和上限。Host 由它生成提示段落，浏览器由它构建渲染器。参数顺序是语言的一部分，因此调换参数会改变 Session 日志中已有内容块的含义。

**绘制。** 浏览器为 Chat 视图的 `conversation.chat.fence` 插槽注册 `openui` 和 `openui-lang`。只有助手消息的文本会提供给该插槽；工具结果、推理过程和页面保持为代码。围栏块增长时，已完成的元素保持挂载，内容块也不会变矮。完整但无法画出任何元素的内容块以代码显示原文并附一行说明；有元素被丢弃的内容块会注明。在解析任何内容块之前，先按写出所有名称后的大小衡量其语句：含有 `@Each`、`Query`、`Mutation`、`$` 变量、互相引用的名称，或任一语句超过展开上限的程序以代码显示，复制时保留原文。

**模型可见内容。** 内容块是助手消息的一部分，因此 Session 日志已经保存它，重放时会再次绘制。按钮的请求只以用户发送的消息到达模型。

**库的边界。** 渲染器没有工具提供者，因此 `Query` 和 `Mutation` 什么也不运行，`publishObservability` 关闭。`bundle-plugin.ts` 在打包时从库中移除开发者组件和使用情况上报，当升级移动了任一处时构建失败。

<a id="model-experience"></a>
## 模型体验

### 界面元素段落

#### 模型看到什么

一个名为 `openui:interface-parts` 的系统提示段落：何时使用内容块、何时用纯文本，OpenUI Lang 的语法，每个元素和三个动作的签名，以及两个示例。

#### Token 影响

插件挂载且启用时，每个请求固定增加约两千五百个 token。回答中的内容块保留在历史中直到压缩。

#### KV Cache 影响

段落文本不依赖时间、身份或配置值，因此请求前缀保持稳定。元素升级会使前缀改变一次。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **按钮等待回答结束** — 回答仍在到达时，其他元素可用，按钮处于禁用状态。
- **没有实时数据** — 内容块显示模型写入的值，不会拉取或刷新。
- **屏幕上的改动不保存** — 表单值、排序和勾选只在内容块显示期间存在；字段值只通过发送的消息进入 Session。
- **仅 Chat 视图** — 频道消息和页面以代码显示原文。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
