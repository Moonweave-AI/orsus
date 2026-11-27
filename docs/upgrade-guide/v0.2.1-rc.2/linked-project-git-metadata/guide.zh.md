---
kind: upgrade-guide
description: "关联项目的保存与数据操作拒绝修改 Git 元数据。"
---

# 关联项目拒绝写入 Git 元数据

[English](guide.md) | 中文

## 变更

- 当请求路径或解析后的路径属于 Git 元数据（`.git` 以及文件系统视同它的写法）时，`space` Remote 拒绝保存关联项目文件、保存或恢复挂载页面以及删除其原文件，并以 `space-project/invalid-path` 和 `details.reason: 'repository-metadata'` 失败；`readProject` 将此类文件报告为不可写。
- `dataApply` 以及使用关联文件来源的 Agent 数据工具以 `forbidden` 拒绝同样的编辑、创建、移动、重命名和删除。读取不受影响。

此前版本允许挂载写入者通过其中部分操作修改此类文件。

## 迁移

1. 使用 Git 或产品文件操作之外的其他工具修改仓库元数据。
2. 如果你的客户端处理 `space-project/invalid-path`，请在 `details.reason` 为 `repository-metadata` 时告知用户内容未保存。
3. 确认保存普通项目文件仍然成功。
