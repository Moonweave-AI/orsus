---
kind: upgrade-guide
description: "新数据库只有“名称”列，从未保存过列的已有数据库也一样。"
---

# 定义数据库需要的列

[English](guide.md) | 中文

## 变更

过去，没有保存列定义的数据库显示六列：`name`、`status`、`owner`、`date`、`area` 和 `risk`，其中 `name` 锁定。现在只显示未锁定的 `name`。这适用于 `kind: "db"` 的 `createDoc`，也适用于从未保存过列的现有数据库。已保存的列和行数据不变。

## 迁移

1. 向新数据库写入 `status`、`owner`、`date`、`area` 或 `risk` 的程序必须先在结构中添加这些列。
2. 现有数据库缺少默认列时，在数据库页面重新添加。
3. 新建数据库并读取其结构进行验证。
