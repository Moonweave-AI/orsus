---
kind: upgrade-guide
description: "Orsus Memory 的结构化输出 API 将通过校验的 JSON 公开为 unknown，由调用方解码所用字段。"
---

# Orsus Memory 结构化输出类型

[English](guide.md) | 中文

## 变更

`validateStructuredOutput()`、`ModelGateway.generateStructured()`、`ModelGateway.generateWithEscalation()` 和 `MemoryModelPort.generateJson()` 不再接收 TypeScript 结果类型参数。`FourLayerValidationResult.parsed`、`StructuredGenerationResult.data` 和模型端口的 `data` 类型均为 `unknown`。这些 API 仍按提供的 JSON Schema 校验响应。校验器和网关保留提供方响应的规范化，以及已配置的业务和来源检查。

直接生成调用会区分调用方取消（`CANCELLED`）和本地截止时间已到（`TIMEOUT`）。截止时间涵盖 HTTP 响应正文读取。已发送的生成请求若结算状态未知，会停止继续调用提供方。

## 迁移

1. 移除调用中的结果类型参数，以及引用 `FourLayerValidationResult` 和 `StructuredGenerationResult` 时传入的类型参数。将自定义 `MemoryModelPort` 适配器改为实现非泛型 `generateJson` 方法。
2. 解码 `parsed` 前先处理校验失败。使用升级调用时，先确认 `outcome === 'succeeded'`，再读取 `result.data`。使用现有的任务解析器解码返回值，或通过 TypeScript 类型缩窄检查所需字段。
3. 确认有效结果会传给解码器，无效响应仍走调用方原有的错误或延期处理路径。
4. 在 `ModelGatewayError` 处理中分别处理 `CANCELLED` 和 `TIMEOUT`。提供方请求的结算状态未知时，留待核对后再决定是否重新提交。
