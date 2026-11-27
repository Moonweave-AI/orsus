---
kind: upgrade-guide
description: "编制插件更新需求单和常驻成员记录，以保存试用安排及所有者决策。"
---

# 编制试用记录

[English](guide.md) | 中文

## 变更

启用 Workforce 后，Host 以第 2 版打开 `workforce_record` 存储域。已有记录直接沿用，不改写。Workforce 不打开 `requisition` 和 `workforce_review_sessions` 存储域，其已存数据保持原样。

## 迁移

1. 停止 Host，在升级前备份已配置的存储后端。
2. 用同一配置档和存储后端启动新版 Host。Workforce 插件打开该存储域时会更新版本。
3. 确认 `ctx.workforce.records()` 返回此前的记录。如果可能需要用旧版 Host 重新打开数据，请保留备份。
