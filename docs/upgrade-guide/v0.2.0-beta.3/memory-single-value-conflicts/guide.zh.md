---
kind: upgrade-guide
description: "记忆现在让不同来源对同一主体和谓词的主张相互竞争：不同的值记为有争议，相同的值返回现有事实。"
---

# 单值记忆主张跨来源竞争

[English](guide.md) | 中文

## 变更

同时给出 `entity` 和 `predicate` 的主张，此前会按来源、信任级别、标签集合和来源名称各占一个槽位，因此不同消息中的主张都作为当前值保存。现在它们按租户、命名空间、主体和谓词共用一个槽位：

- 不同的值记为 `disputed`，并由 `memoryEngine.listConflicts` 列出，包括来自 `untrusted` 写入或 Resident 提取的值；
- 相同的值返回现有事实 ID 并追加其来源。该事实保留最初的标签和元数据。`verified` 主张重述信任级别较低的受支持事实时，返回其确认后版本的 ID；
- 一次提取回执中的多条事实可以带相同的 ID。

有争议的值：

- 只有人能裁决争议：保留第一条、第二条或两条都保留（`memoryEngine.resolveConflict` 传 `keep_fact` 或 `keep_both`；记忆页面发送 `keep-both`）。被否决的值变为 `superseded`；在恢复之前，该值以及仅由它引用的来源段落都不再召回。智能体再次写入该值时得到操作 `NOOP` 和 `keptInstead`，不保存任何内容；`verified` 写入会再次询问。智能体调用 `memory.resolveContradiction` 会以 `MEMORY_FORBIDDEN` 失败；
- 写入模型的 `UPDATE` 另存一条 `disputed` 事实，而不是替换原有事实。保留新值会同时关闭该更新所否定的所有值；
- 本人亲自说明的变化（例如“我搬到里昂了”）无需裁决：新值成为当前值，旧值变为 `superseded`，通过 `supersedesFactId` 关联并可恢复。引用的、将来的或有期限的变化，其他说话者的陈述，以及 `commitExtraction` 仍记为有争议；
- 召回的记忆会列出待决冲突，`EngineConflictItem` 增加字段 `existingRecordedAt` 和 `existingCitations`；
- 编辑或取代一条有争议的事实后，它仍有争议；若新值与当前值相同，则关闭该有争议事实，并将其来源并入当前事实；
- `verified` 重述不会提升有争议的值。

假设：

- 与假设值相同的受支持主张会以同一 ID 将该事实提升为 `supported`；若另有当前值，则提升为 `disputed`；
- 假设不是当前值：之后不同的受支持主张不与它冲突；
- 没有当前值时，互相矛盾的未确认主张列为冲突。

受影响的是 `memory.remember`、`recordFact`、`retainFact` 和 `commitExtraction` 的调用方，以及记忆页面的用户。已存储的事实不改写。新主张会加入早期事实的槽位，但此前已经互相矛盾的早期事实仍然彼此分开。除非操作设置了新的 `applicability_qualifiers` 字段，`POST /v1/facts:propose` 的行为不变。

## 迁移

1. 不要假定 `memory.remember` 返回新的事实 ID 或 `supported` 状态的值。从 `memory.listFacts` 读取 `epistemicStatus`。
2. 要记录替换而不是竞争主张，请传入 `supersedes` 并给出当前事实 ID。
3. 在记忆页面或用 `memoryEngine.resolveConflict` 处理争议。
4. 验证升级：从两个会话对同一 `entity` 和 `predicate` 写入两个不同的值，`listConflicts` 返回一项。
