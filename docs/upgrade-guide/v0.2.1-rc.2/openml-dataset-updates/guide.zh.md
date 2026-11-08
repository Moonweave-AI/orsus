---
kind: upgrade-guide
description: "OpenML F5 需要选择数据集，并返回该数据集的公开版本。"
---

# OpenML 数据集更新需要选择数据集

[English](guide.md) | 中文

## 变更

OpenML F5 原先无需输入即可读取研究目录，现在读取所选数据集的最新公开版本。此前未选择数据集的 F5 订阅需要重新创建。

## 迁移

1. 在信息流中移除原有的 OpenML F5 订阅。再次选择 OpenML F5，输入公开数据集 ID 或网址，例如 `61` 或 `https://www.openml.org/d/61`。
2. 确认结果按版本降序显示所选数据集，且可打开保留版本的说明。如需持续接收版本更新，请重新启用采集。
