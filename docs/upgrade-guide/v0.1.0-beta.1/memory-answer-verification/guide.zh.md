---
kind: upgrade-guide
description: "Orsus Memory 的答案验证要求使用为当前读取者签发的上下文包，并配置判定模型。"
---

# Orsus Memory 答案验证

[English](guide.md) | 中文

## 变更

`MemoryPipeline.verifyAnswer()` 过去在引用仍可用且未检测到矛盾时返回支持。现在只有判定模型认定所引用的证据确实能推出主张时才返回支持。如果引用均可用但证据不足，调用方可能收到 `unsupported`，同时缺失引用列表为空。

## 迁移

1. 调用 `MemoryPipeline.buildContext()` 为已认证的读取者签发新的上下文包。使用相同的命名空间和读取者，将完整的包传给同一实例上的 `MemoryPipeline.verifyAnswer()`。直接调用 `composeContextPack()` 和 `verifyAnswerCitations()` 时，通过 `ComposeDeps.citationBinding` 为两次调用传入同一个 `ContextPackCitationBinding` 实例。
2. 配置 `judge_llm` 使用的模型路由。以同一个引用分别验证一条有证据支持的主张和一条无关主张，确认分别返回 `supported` 和 `unsupported`。在判定模型未配置时处理 `LLM_NOT_CONFIGURED`。
