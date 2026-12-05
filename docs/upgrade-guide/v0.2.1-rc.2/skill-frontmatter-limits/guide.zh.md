---
kind: upgrade-guide
description: "名称超过 64 个字符或描述超过 1024 个字符的 skill 不再加载。"
---

# Skill 名称与描述长度限制遵循 Agent Skills 规范

[English](guide.md) | 中文

## 变更

skill 加载器现在强制执行 [Agent Skills](https://agentskills.io/specification) 的限制：名称至多 64 个字符，描述至多 1024 个字符。`name` 超过 64 个字符或 `description` 超过 1024 个字符的 skill 会被忽略并在日志中给出警告，此前它们可以加载。超过 500 个字符的 `compatibility`、非字符串的 `license`、非映射的 `metadata` 或格式错误的 `allowed-tools` 会被从 skill 中丢弃并给出警告，skill 仍会加载。目录名与 `name` 不同时只给出警告。符合规范的 skill 不受影响。

提供方也获得可选字段：`SkillSummary` 带有 `license`、`compatibility`、`allowedTools` 和 `publication`，`SkillProvider` 可以实现 `readResource`、`pendingReviews` 和 `review`。现有提供方继续可用。第三方 skill 在有人提交 `/skill-review approve <name> <digest>` 之前保持隐藏；审查账本需要密钥文件 `reviewKeyPath`（默认 `<dshHome>/skill-review.key`）。

## 迁移

1. 在 skill 根目录中搜索以 `skill file` 开头、以 `the limit is 64` 或 `the limit is 1024` 结尾的警告。
2. 缩短对应 `SKILL.md` 中的 `name` 或 `description`，并保持名称与其目录名一致。
3. 确认下一次目录刷新后该 skill 出现在会话 skill 目录中。
