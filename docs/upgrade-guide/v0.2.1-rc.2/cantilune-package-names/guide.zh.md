---
kind: upgrade-guide
description: "Cantilune 替换了 Harness 包命名空间、SDK 导出、Python 导入和自有提供方标识。"
---

# Cantilune 包和 SDK 名称

[English](guide.md) | 中文

## 变更

Harness 包从 `@deepseek-ai/dsh*` 迁移到 `@moonweaveai/cantilune*`。官方适配器包变为 `@moonweaveai/cantilune-llm-cantilune`，其自有路由变为 `cantilune-official`。TypeScript 高层 SDK 导出 `CantiluneHarness`、`CantiluneHarnessOptions` 和 `createProcessCantiluneHarness`，替代原来的 `DeepSeekHarness` 系列名称。Python 分发包变为 `cantilune-sdk` 和 `cantilune-runtime-bin`，导入使用 `cantilune` 和 `cantilune_runtime`。

这些是应用自身的标识。外部 DeepSeek 模型 ID、API 端点、响应头以及 pi-ai 中的 `deepseek` 提供方保留上游名称。官方 SDK 默认模型为 `deepseek-flash`。

## 迁移

1. 将包清单和 `cordis.yml` 中的 Harness 依赖、TypeScript 导入及插件引用更新为 `@moonweaveai` 包。将适配器后缀 `llm-deepseek` 替换为 `llm-cantilune`。不要重命名无关第三方包或任意持久化字符串。
2. 将 TypeScript SDK 调用更新为 `@moonweaveai/cantilune-sdk-client` 的新导出。将 Python 依赖更新为 `cantilune-sdk` 和 `cantilune-runtime-bin`，并将 `from deepseek_harness import DeepSeekHarness` 替换为 `from cantilune import CantiluneHarness`；自定义运行时导入使用 `cantilune_runtime`。
3. 内置 API 密钥路由使用 `cantilune-official`，账号路由使用 `cantilune-account`。自定义账号插件从 `@moonweaveai/cantilune-cantilune-account` 导入 `CantiluneAccount` 并使用 `ctx.cantiluneAccount`，替代原来的 `DeepSeekAccount` 和 `ctx.deepseekAccount` 名称。显式上游模型 ID 和 pi-ai 提供方 ID 仍须采用各提供方支持的值。Harness 自有的凭据和端点环境设置使用 `CANTILUNE_API_KEY` 和 `CANTILUNE_BASE_URL`，保留原本打算使用的值。
4. 保持相同的 `DSH_HOME` 和现有会话文件。默认 Harness 主目录仍为 `~/.dsh`；本次包迁移不要求重命名其内容。自定义 Desktop 实例遵循[开发数据路径指南](../isolated-desktop-development/guide.zh.md)。
5. 重新构建应用，确认新 SDK 导入能够解析，并通过已配置的 `dsh` 配置方案运行一轮任务。恢复自动任务之前，确认它打开了预期的现有主目录，且能够解析配置的提供方和模型。
