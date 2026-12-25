---
kind: upgrade-guide
description: "每个会话在第一个回合之前把工作区文件保存为检查点，旧的自动检查点会被删除。"
---

# 会话开始时保存检查点

[English](guide.md) | 中文

## 变更

在组织配置文件中，位于 Git 工作目录的会话现在会在第一个回合之前把工作区文件保存为 `refs/orsus/checkpoints/` 下的一个提交。索引、HEAD、分支、stash 和文件保持不变。第一次工具调用会等待保存完成。无法保存时，检查点列表会说明原因。

保留最新的 200 个自动检查点，最长 30 天；更早的连同引用一起删除。成员保存的检查点不受这些限制影响。删除检查点现在会同时删除它的引用。

## 迁移

无需操作。要调整限制，在 `cordis.yml` 的 `@moonweaveai/orsus-experimental-workspace-comms` 条目上设置 `startCheckpointTimeoutMs`、`startCheckpointMaxFiles`、`startCheckpointMaxBytes`、`startCheckpointKeep` 或 `startCheckpointKeepDays`。确认方法：在新会话中发送第一条消息，然后打开会话摘要里的检查点。
