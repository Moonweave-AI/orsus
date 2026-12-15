---
kind: upgrade-guide
description: "Orsus Memory 校验观察记录重试和事实提案，要求显式指定状态更替，并按命名空间限制任务读取。"
---

# Memory REST 协议

[English](guide.md) | 中文

## 变更

`POST /v1/facts:propose` 要求提供 `ProposedKnowledgeAction` 声明的字段，包括必须显式传入的可空字段。无效或未知字段返回 `422 VALIDATION_FAILED`，字段路径位于 `details.field`。批量请求格式有误时，流水线不会处理其中的任何操作。服务端保留 `neutral` 极性、`defer` 操作以及证据引用中的 `required_for_derivation: true`。

`POST /v1/memories:correct` 和 `MemoryPipeline.correctMemory()` 的 `change_type` 默认值为 `corrects`，与传入日期无关。曾以日期表示状态更替的客户端需要显式设置 `supersedes`。

`GET /v1/jobs/{id}` 要求调用方对任务所属命名空间拥有读取权限。任务不存在或不可访问时均返回 `404 NOT_FOUND`。

重复提交同一租户下的 `source_id` 和 `source_event_id` 时，如果命名空间或会话有变，`POST /v1/observations` 返回 `409 IDEMPOTENCY_CONTENT_CONFLICT`，即使内容相同。批量写入在对应条目的结果中报告冲突。

收到 `remember` 或 `correct` 时，写入回执确认原始观察记录已接收，并报告 [Retain 快速路径状态](../memory-retain-partial-flush/guide.zh.md)。重试沿用原记录的发言者和指令。`fast_path_job_id` 为 null。

`POST /v1/feedback` 要求使用签发给当前身份的上下文包，对回执中的所有范围有读取权限，并对反馈命名空间有读写权限。每个条目的 `presented` 标记必须与记录的呈现结果一致。事实纠正必须指向实际呈现过版本的事实。旧回执缺少呈现证据时，应先生成新包再提交条目或纠正反馈。

直接调用 PostgreSQL 观察记录列表查询或分段游标更新时，必须提供会话所属的命名空间。

## 迁移

1. 事实提案中的每项操作都应提供完整的 [`ProposedKnowledgeAction`](../../../../packages/experimental/memory-pipeline/src/types.ts)。`target_fact_id`、`valid_from` 或 `valid_to` 没有值时显式传入 `null`。从写入回执中读取观察记录 ID 和 `content_sha256`，分别填入 `observation_id` 和 `source_content_hash`，并提供 Unicode 码点偏移量。按 `details.field` 修正字段后再重试。
2. 实际状态发生更替时，设置 `change_type: "supersedes"` 和生效时间 `valid_from`。纠正原有记录时使用 `"corrects"` 或省略该字段。通过 `GET /v1/memories/{id}/history` 核对版本和有效时间区间。
3. 轮询任务时使用对来源命名空间有读取权限的身份。将自定义 `MemoryStoragePort.getJob` 适配器及 SQLite 的直接调用改为接收请求对象，包含 `tenant_id`、`job_id` 和 `namespaces`。查询时使用请求中的命名空间列表限定范围。空列表不授予权限。确认仅有写入权限的身份收到 `404`。
4. 重试观察记录时使用原有的 `namespace`、`session_id` 和内容。来自同一来源的不同事件应使用不同的 `source_event_id`。确认原样重试返回原有观察记录 ID，跨会话复用返回冲突。对于 `remember` 和 `correct`，查看写入回执中的 `fast_path_converged`。删除请求使用 `POST /v1/memories:forget`。
5. 使用该包的 `query_id` 和 `context_pack_id`，为不同的包使用不同的反馈事件 ID。依据 `reader_presented_ids` 设置 `items[].presented`。只有已呈现的条目可设为 `utilized: true`。将已呈现的事实用作 `factual_correction.target_fact_id`，并提供反馈命名空间中的来源。作用域变化或缺少呈现证据后，生成新的上下文包。自定义适配器须保存读取方绑定，按 `getExposureReceipt` 的请求对象限定范围，并通过原子的 `recordFeedbackEvent` 返回去重结果。
6. 调用 `observations.listBySession(ctx, namespace, sessionId, range)` 和 `observations.advanceSegmentationCursor(ctx, { namespace, sessionId, ... })` 时传入 `namespace`。确认两个命名空间使用同一个会话 ID 时各自维护序号游标。
