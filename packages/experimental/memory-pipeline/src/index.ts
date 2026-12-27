/**
 * Public Orsus Memory API, Cordis services, storage and model adapters, and HTTP server.
 * @module @moonweaveai/orsus-experimental-memory-pipeline
 */

import type { Context } from '@moonweaveai/cordis'
import {
  apply as bridgeApply,
  Config as MemoryEngineConfig,
  type OrsusMemoryEngineSchemaConfig,
} from './cordis-bridge.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './config.ts'
export * from './reader-tokens.ts'
export { SOURCE_DOCUMENT_VERSION, sourceDocumentText } from './source-document.ts'
export * from './utils.ts'
export * from './telemetry.ts'
export * from './writer-diagnostics.ts'
export * from './prompts.ts'
export * from './ports.ts'
export * from './discourse.ts'
export * from './extract.ts'
export * from './reconcile.ts'
export * from './conflicts.ts'
export * from './retain.ts'
export * from './session-flush-lifecycle.ts'
export * from './consolidate.ts'
export * from './graph-ppr.ts'
export * from './reflect-gap.ts'
export * from './submodular-pack.ts'
export * from './recall.ts'
export * from './compose.ts'
export * from './stages/stage8-lifecycle.ts'
export * from './multi-agent.ts'
export * from './cua-procedures.ts'
export * from './model-budget.ts'
export * from './pipeline.ts'
export * from './api/server.ts'
export * from './live-server.ts'
export {
  MemoryPipelineServiceAdapter,
  OrsusMemoryEnginePlugin,
  OrsusMemoryEngineServiceImpl,
  applyMemoryPipelineBridge,
  namespaceToOrsusScope,
  orsusScopeToNamespace,
  type EngineFlushSessionResult,
  type EngineMentalModelItem,
  type EngineReflectResult,
  type EngineRetainReceipt,
  type MemoryPipelineCordisBridgeConfig,
  type OrsusMemoryEnginePluginConfig,
  type OrsusMemoryEngineSchemaConfig,
  type OrsusMemoryStorageMode,
} from './cordis-bridge.ts'
export { default } from './cordis-bridge.ts'
export * from './adapters/in-memory-storage.ts'
export * from './adapters/math-adapter.ts'
export * from './adapters/model-gateway.ts'
export * from './adapters/orsus-ctx-llm.ts'
export * from './adapters/pg-storage.ts'

/** Cordis plugin name for {@link OrsusMemoryEnginePlugin}. */
export const name = 'memory-pipeline'

/** Zero required Cordis service dependencies so offline/unconfigured Orsus installs boot cleanly without APIs. */
export const inject: string[] = []

/** Schemastery schema for {@link OrsusMemoryEnginePlugin} validated by Cordis at load time. */
export const Config = MemoryEngineConfig

/**
 * Mount the Orsus Memory engine plugin onto a Cordis context.
 * @param ctx - Orsus Cordis plugin context.
 * @param config - Validated serializable plugin configuration.
 */
export function apply(ctx: Context, config?: OrsusMemoryEngineSchemaConfig): void {
  bridgeApply(ctx, config)
}
