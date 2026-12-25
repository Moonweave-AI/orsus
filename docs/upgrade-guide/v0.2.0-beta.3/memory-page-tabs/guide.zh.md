---
kind: upgrade-guide
description: "记忆页面默认打开“摘要”；记忆列表移至 #/memory/all，地图移至 #/memory/map，并且不再导出 MemoryGraphView。"
---

# 记忆页面的标签页与地址

[English](guide.md) | 中文

## 变更

记忆页面有四个标签页，各有自己的地址：`#/memory`（摘要）、`#/memory/all`（全部记忆）、`#/memory/map` 与 `#/memory/history`。此前 `#/memory` 打开的是列表。指向列表某个视图（例如实体或来源）的旧 `#/memory/<view>` 链接仍会打开该视图。

`@moonweaveai/orsus-experimental-client-ui-knowledge` 不再导出 `MemoryGraphView`、`MemoryGraphViewProps` 和 `MemoryExplorerView`。记忆列表中的实体图谱及其外观设置已移除；地图显示名称、记忆及其关系。

## 迁移

1. 把期望在 `#/memory` 看到列表的书签、链接与浏览器测试改为 `#/memory/all`。
2. 移除对 `MemoryGraphView` 的导入；用指向 `#/memory/map` 的链接代替嵌入图谱。
