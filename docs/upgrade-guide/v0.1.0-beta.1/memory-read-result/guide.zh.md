---
kind: upgrade-guide
description: "Orsus Memory 通过 memory_recall 输出编译后的记忆上下文，Memory Studio 只返回准入的证据。"
---

# Orsus Memory 读取结果

[English](guide.md) | 中文

## 变更

在启用 `memory-pipeline` 的配置中，`memory_recall` 在有可用记忆时向模型显示已授权的记忆上下文。旧版工具始终以 JSON 显示召回结果。Memory Studio 返回符合上下文预算并通过最终访问权限检查的候选条目和历史记录。未配置大语言模型时，记忆召回会返回 `LLM_NOT_CONFIGURED`。设置更新中的 `llmRoleOverrides` 会替换旧映射，以便调用方删除覆盖项并恢复默认模型路由。

流水线提供方只返回参与召回排名的事实，应用请求的可信等级下限，并保留各可信等级条目的检索分数。省略两个时间字段的当前读取可以使用 PageRank。流水线提供方移除了分数乘数 `untrustedRecallWeight` 与未使用的 `consolidationCron` 提示。

事实模式搜索可以返回包含精确 `current` 版本和 `superseded_entries` 的更新链。使用历史端点读取双时态事实历史。V8 上下文包呈现原文片段或显式的事实视图。

工作状态根据用户显式提供的目标和问题元数据生成。旧版本可能将用户的第一条消息当作目标，或根据标点符号判断问题。PostgreSQL 仓库的 `getWorkingState` 现在要求传入命名空间。

## 迁移

1. 如果集成将 Session 中 `memory_recall` 的结果文本解析为 JSON，请让它在这些配置中接受格式化的记忆文本。集成运行于 Host 时，可用 `ctx.memory.compile()` 获取带类型的事实元数据。
2. 在 Orsus 设置 → 模型中为配置选择默认模型。调用 `memory_recall`，确认结果包含相关且已授权的记忆。
3. 通过 `ctx.memoryEngine.updateEngineSettings()` 更新 `llmRoleOverrides` 时，请提交所有要保留的覆盖项。在映射中省略某个角色即可使用其默认路由。
4. 从 `cordis.yml`、补丁及覆盖文件的 `memory-pipeline` 条目中移除 `untrustedRecallWeight` 与 `consolidationCron`。独立的 `memory-sqlite` 提供方仍使用这两个配置键。要提高读取的可信等级下限，请指定 `minTrust`。
5. 读取会话当前工作状态时，将 `ContextPack.working_state_summary` 和传给 Compose 的 `session_id` 替换为 `GET /v1/working-state?namespace=…&session_id=…` 或 `MemoryPipeline.getWorkingState()`。有权限但尚无工作状态的会话在 HTTP 返回 `{"working_state":null}`。上下文包携带查询的 `recorded_time_cutoff`，供稍后验证引用时读取原有事实版本。
6. 使用文本类型的 `metadata.goal` 保存显式目标。将 `metadata.question` 设为文本，或设为 `true` 以采用当前观察记录正文。直接使用 PostgreSQL 仓库的调用方改用 `getWorkingState(ctx, namespace, sessionId)`。确认普通消息不会填充目标或问题字段。
7. 自定义适配器需实现 `MemoryStoragePort.readFactControls` 和 `writeFactControl`，持久化所有者范围内的固定、暂停与审计记录。读取时返回涵盖策略、权限和来源变更的修订号，拒绝对已撤回事实的写入。暂停的事实及其证据会从召回、组装和引用验证中排除。重启后仍可在记忆库中查看状态。
