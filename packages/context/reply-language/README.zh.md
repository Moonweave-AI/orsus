---
description: "根据成员已保存的偏好，向系统提示词加入回复语言说明的上下文插件。"
kind: "package-reference"
---

# @moonweaveai/dsh-reply-language

[English](README.md) | 中文

## 概述

`dsh-reply-language` 在成员选择了回复语言时，向系统提示词加入一个 `reply-language` 段落。该段落属于已记录的系统消息，因此模型可见文本可由 Session 还原。

## 目录

- [使用本包](#use-this-package)
- [源码地图](#source-map)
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

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

同组包见 [Context group](../README.zh.md)。
