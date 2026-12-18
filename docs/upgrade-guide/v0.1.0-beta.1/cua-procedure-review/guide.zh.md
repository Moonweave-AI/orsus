---
kind: upgrade-guide
description: "启用记忆时，CUA 编译的流程需要人工批准后才能回放，且不再生成本地技能文件。"
---

# 回放前请先批准 CUA 学习的流程

[English](guide.md) | 中文

## 变更

挂载 `ctx.memoryEngine` 时，`cua_compile_skill` 之前会立即注册技能，并将文件写入 `~/.orsus/skills` 或 `persistDir`。现在它会将候选流程保存到绑定智能体的记忆中。未绑定智能体时，候选流程属于当前会话。即使在编译流程的同一进程里，回放时也会检查审批状态。未启用记忆的配置仍使用本地文件。

## 迁移

1. 将 `cua_compile_skill` 的调用方改为读取 `ingestedInMemory`、`procedureId` 和 `reviewState`。启用记忆时，请停止依赖 `persistDir`、`persistedSkillPath` 或 `registeredInCatalog` 查找流程。
2. 打开记忆，检查候选流程的步骤和运行环境。如果流程仅存在于本地文件或旧版未绑定的智能体编号下，请在目标会话中重新录制并编译。已有文件保留在原处。
3. 仅批准你信任的流程。在匹配的环境中运行 `cua_replay_skill`，将 `skillName` 设为已批准的流程编号。确认返回的 `procedureId` 与之相符，且 `outcomeRecorded` 为真。
