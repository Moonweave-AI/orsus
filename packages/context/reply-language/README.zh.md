---
description: "根据成员已保存的偏好，向系统提示词加入回复语言说明的上下文插件。"
kind: "package-reference"
---

# @moonweaveai/cantilune-reply-language

[English](README.md) | 中文

## 概述

`dsh-reply-language` 在成员选择了回复语言时，向系统提示词加入一个 `reply-language` 段落。该段落属于已记录的系统消息，因此模型可见文本可由 Session 还原。

## 目录

- [使用本包](#use-this-package)
- [源码地图](#source-map)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 `memberPreferences` 之后挂载本插件。`member` 选择偏好记录，默认为 `owner`。未设置偏好时不添加段落。`replyLanguageText` 生成段落文本。

-----

<a id="source-map"></a>
## 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口与提示段落文本。 |

-----

<a id="model-experience"></a>
## 模型体验

### 回复语言段落

#### 模型看到的内容

成员选择英文或简体中文时，系统提示词包含一个 `reply-language` 段落，要求模型使用该语言回复（除非用户要求其他语言），并保持代码、标识符、文件路径和引用文本不变。选择 `match-interface` 时跟随成员的界面语言。未作选择，或界面语言不是英文或中文时，该段落为空。

#### Token 影响

存在该段落时为一句固定长度的文字，否则为零 token。

#### KV Cache 影响

该段落位于系统提示词中，因此更改偏好会改变提示词文本，并使该段落之后的缓存前缀失效；偏好不变时前缀保持稳定。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **两种语言**——只有英文和简体中文会生成段落，不提供其他语言。
- **每个 Host 一个成员**——`member` 是配置项，因此 Host 上的所有 agent 遵循同一条偏好记录。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

同组包见 [Context group](../README.zh.md)。
