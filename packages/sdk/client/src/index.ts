/**
 * TypeScript client SDK for the Cantilune runtime: spawn the
 * same-version `dsh --profile sdk` runtime as a subprocess and drive agent
 * turns over stdio JSON-RPC. `CantiluneHarness` is the high-level run API;
 * `HarnessClient` is the lower-level protocol client. A pure library — it
 * registers nothing on a Cordis context. HostUnaryClient connects to an
 * existing local Host independently of the subprocess API. Named profiles and ordered patch
 * files customize the runtime process it spawns.
 *
 * @module @moonweaveai/cantilune-sdk-client
 */

export { CantiluneHarness, HarnessSession, validatedSessionEvent } from './api.ts'
export type { RunOptions } from './api.ts'
export {
  HarnessClient,
  RequestTimeoutError,
  SdkProtocolError,
  TransportClosedError,
} from './client.ts'
export type { NotificationSubscription } from './client.ts'
export { JsonRpcResponseError } from '@moonweaveai/cantilune-sdk-protocol'
export type {
  ContentBlock,
  SdkPromptContentBlock,
  CantiluneHarnessOptions,
  HarnessClientOptions,
  HarnessNotification,
  NotificationFilter,
  RunResult,
} from './types.ts'
export { createHostUnaryClient } from './host-unary.ts'
export type { HostUnaryClient, HostUnaryClientOptions } from './host-unary.ts'
