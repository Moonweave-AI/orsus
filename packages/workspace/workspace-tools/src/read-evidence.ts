/** Exact successful tool-read metadata, separate from declarations and approval. @module orsus-workspace-tools/read-evidence */
import type { DataReference, DataVersion } from '@moonweaveai/orsus-data-tree'
import type { OrsusCallContext } from './types.ts'

/** Bounded source identity and returned range; content bytes remain with their source owner. */
export interface NativeReadObservation {
  readonly reference: DataReference
  readonly digest: string | null
  readonly range: { readonly unit: string; readonly start: number; readonly end: number } | null
  readonly truncated: boolean
  readonly availability: DataVersion['availability']
  readonly retention: DataVersion['retention']
  /** Successful exact-version capture, separate from the source metadata observed during the read. */
  readonly capture?: { readonly versionId: string; readonly availability: 'readable'; readonly retention: 'source' | 'retained' }
}

/** Trusted callback after a successful read, before its result is acknowledged to the model. */
export type NativeReadObserver = (observation: NativeReadObservation, call: OrsusCallContext, readIndex: number) => Promise<void>
