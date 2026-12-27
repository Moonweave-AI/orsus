---
kind: upgrade-guide
description: "Claude Code 和 Codex 已内置，并运行计算机上安装的程序；Web 和 Desktop 不再提供它们的附加组件。"
---

# 使用已安装的 Claude Code 和 Codex

[English](guide.md) | 中文

## 变更

Web 和 Desktop 现在自行运行 Claude Code 和 Codex 提供方。插件页不再提供附加组件 `@moonweaveai/orsus-subagent-claude-code` 和 `@moonweaveai/orsus-subagent-codex`；已启用其中任一组件的配置会在下次启动时移除它。工具 `subagent_claude_code` 和 `subagent_codex` 随之移除，智能体改用命令行智能体工具启动工作者。两个提供方都运行计算机上安装的 `claude` 或 `codex` 程序，不再使用自带副本。

## 迁移

1. 在计算机上安装 Claude Code 或 Codex，并在其中登录。
2. 打开**设置 → CLI 智能体**，确认已找到程序且已启用。
3. 把提示词和技能中的 `subagent_claude_code` 和 `subagent_codex` 换成 `@Claude Code` 这样的提及，或让智能体自行选择工作者。
4. 没有工作区层的配置（如 headless）仍可照常使用这两个附加组件。
