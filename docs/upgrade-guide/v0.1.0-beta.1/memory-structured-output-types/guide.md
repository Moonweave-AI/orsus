---
kind: upgrade-guide
description: "Orsus Memory structured-output APIs expose validated JSON as unknown so consumers can decode the fields they use."
---

# Orsus Memory structured-output types

English | [中文](guide.zh.md)

## Change

`validateStructuredOutput()`, `ModelGateway.generateStructured()`, `ModelGateway.generateWithEscalation()`, and `MemoryModelPort.generateJson()` no longer take a TypeScript result type parameter. `FourLayerValidationResult.parsed`, `StructuredGenerationResult.data`, and the model port’s `data` have type `unknown`. The APIs still validate the supplied JSON Schema. The validator and gateway retain provider response normalization and the configured business and source checks.

Direct model generation distinguishes caller cancellation (`CANCELLED`) from expiration of its local deadline (`TIMEOUT`). The deadline covers the HTTP response body. A dispatched generation with unknown settlement stops before another provider call.

## Migration

1. Remove result type arguments from calls and from references to `FourLayerValidationResult` and `StructuredGenerationResult`. Update custom `MemoryModelPort` adapters to implement the non-generic `generateJson` method.
2. Handle invalid validation results before decoding `parsed`. For escalation, check `outcome === 'succeeded'` before reading `result.data`. Decode the returned value with your existing task parser or use TypeScript narrowing to check the fields you read.
3. Confirm that a valid result reaches its decoder and that an invalid response still follows the caller’s existing error or deferral path.
4. Handle `CANCELLED` separately from `TIMEOUT` in `ModelGatewayError` handlers. Leave provider requests with unknown settlement pending reconciliation instead of automatically repeating the generation.
