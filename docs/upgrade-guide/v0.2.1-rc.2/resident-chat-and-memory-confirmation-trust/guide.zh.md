---
kind: upgrade-guide
description: "聊天消息来源需带已核验的 `trust` 才算所有者输入，记忆确认遵循审批人规则。"
---

# 聊天输入和记忆确认默认拒绝

[English](guide.md) | 中文

## 变更

由人类作者写入的 `chat` 消息来源，只要不是 `untrusted` 就会把常驻智能体的回合提升为 `verified`，因此任何空间成员的私信都等同所有者提示。现在由投递消息的服务在来源上写入 `trust`。`human:` 作者仅在 `trust: 'verified'`（空间的有效所有者）时按 `verified` 计，`agent:` 作者仅在 `trust: 'internal'`（活跃常驻智能体）时按 `internal` 计。没有 `trust` 的来源为 `untrusted`，也不是本地所有者提示。`Duty` 根据自己的所有者核验重写私信上的标记。

为空闲常驻线程召回的记忆现在以来源 `memory-recall` 写入日志，而不是 `user`。其信任为 `internal`，任一召回事实为 `untrusted` 时则为 `untrusted`，且从不算所有者输入。

`memory-confirmation` 提案适用与 `approval` 相同的审批人规则和紧迫措辞筛查。未注册处理函数时，`requestMemoryConfirmation` 以 `memory-confirmation-unavailable` 拒绝；没有处理函数就应用已批准条目会以 `memory-confirmation-unhandled` 失败。`confirmFact` 对无效的 `at` 或已设定终止时间的事实以 `MEMORY_INVALID_REQUEST` 拒绝。

受影响的有：自行写入 `chat` 来源的宿主、断言这些来源的测试，以及把召回记忆消息当作 `user` 来源读取的代码。

## 迁移

1. 宿主代码在 `SpaceChat` 之外构造 `chat` 来源时，用 `chatSource(message, trust)` 传入自己核验过的身份。
2. 更新测试中的预期来源：所有者私信为 `trust: 'verified'`，其他成员为 `'untrusted'`。
3. 用 `source.kind === 'memory-recall'` 匹配召回记忆消息。
4. 在投递确认之前挂载注册确认处理函数的 `tool-memory`，并且只投递审批人符合收件箱审批人规则的记忆确认。
5. 用 `duty` 和 `space-chat` 的私信测试确认：非所有者私信到达线程时带 `trust: 'untrusted'`。
