---
kind: upgrade-guide
description: "Orsus Memory answer verification requires citations from a pack issued to the reader and a configured judge."
---

# Orsus Memory answer verification

English | [中文](guide.zh.md)

## Change

`MemoryPipeline.verifyAnswer()` previously reported support when cited references were live and no contradiction was detected. It now reports support only when the configured judge determines that the cited evidence entails the claim. Callers may receive `unsupported` with an empty list of missing references when all citations remain live but the evidence is insufficient.

## Migration

1. Call `MemoryPipeline.buildContext()` to issue a fresh Context Pack to the authenticated reader. Pass the intact pack to `MemoryPipeline.verifyAnswer()` on the same instance, for the same namespace and reader. Direct users of `composeContextPack()` and `verifyAnswerCitations()` should pass the same `ContextPackCitationBinding` in `ComposeDeps.citationBinding` to both.
2. Configure the model route used for `judge_llm`. Verify a supported claim and an unrelated claim against the same citation and confirm the results are `supported` and `unsupported`, respectively. Handle `LLM_NOT_CONFIGURED` when the judge has no configured model.
