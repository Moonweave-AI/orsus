---
kind: upgrade-guide
description: "Orsus Memory 为每个已完成的 Retain 区间记录各条输入观察记录的处理结果。"
---

# Orsus Memory Retain 来源回执

[English](guide.md) | 中文

## 变更

`retain_window.v15` 中，Retain 根据锚定断言和受阻决定生成逐条来源回执。写入模型成功响应后，若某条来源没有对应的断言、证据引用或受阻决定，Retain 将其记为 `source_only`，派生构建仍为部分完成。此前的 `nonassertion`、`grounded`、`unsupported` 和 `unresolved` 处理结果含义不变。模型输出无法通过结构校验时，Retain 可以报告 `cause: "invalid_model_result"`。独立提出的断言仍可能由原子槽位检查延期。

`POST /v1/sessions:flush` 和 `MemoryPipeline.flushSession()` 通过 `source_receipts` 返回本次完成或重放且已有处理结果的区间。V15 继续使用 `retain-window-sources.v2` 和 `retain-session-sources.v2`。会话汇总通过 `source_only_source_count` 单独计数，范围截至当前作用域世代内最近完成的区间。缺少回执的区间和更早的空缺仍为未知。即使派生处理尚未完成，写入回执也可通过可选的 `source_materialization` 单独报告已核验的 `searchable_text` 或 `locator_only`。根据这些写入结果统计原始来源覆盖率。Cordis 通过 `sourceReceipts` 和 `sessionSourceSummary` 提供区间回执和会话汇总。

## 迁移

1. 启动服务前按[索引检索指南](../memory-indexed-retrieval/guide.zh.md)升级存储。保留现有的作用域、检查点和墓碑数据。
2. 将自定义写入适配器从 V14 别名迁移到 V15 数值 Schema。当前片段使用从 `0` 开始的前几个引用。断言的 `anchor`、`exclusive_at`、`transition.witness` 和 `transition.successor` 在提供时均引用当前片段。阻碍决定的 `anchor` 也引用当前片段。任一可见片段的原文提供所需证据或归属信息时，`support` 和显式说话者 `subject.ref` 可引用该片段。
3. 如果片段 `0` 写着“我的扳手在最上层抽屉里”，使用 `"anchor": 0` 与 `"subject": {"kind": "speaker", "ref": null}` 将断言关联到该片段记录的说话者。省略 `ref` 时采用相同的归属。明确归属于可见片段 `2` 的说话者时，使用 `"ref": 2`。使用整数。片段引用仅在当前写入请求内有效。核对器的 `reconcile_facts.v12` 继续用十进制字符串表示已存与暂存事实的引用。
4. 自定义存储适配器应实现 `commitRetainFallback` 和 `getRetainWindowSourceReceipt`。保存区间回执的版本与作用域，只为所请求的有效区间或观察记录序号返回回执。
5. 处理两个版本的来源回执。确认重试已完成的区间会返回原有结果，且旧区间缺少的回执仍为未知。单独统计仅来源结果、有依据结果和无断言结果。
6. 如果诊断样本上限需要不同于默认的 64 条，请设置 `runtime.writer_diagnostic_max_rows`。将完整的错误计数与追踪样本分开处理。
