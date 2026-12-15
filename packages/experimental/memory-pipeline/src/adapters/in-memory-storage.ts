/** Ephemeral SQLite storage for the memory pipeline. */

import { EmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import type { CompleteMemoryStoragePort } from '../ports.ts'

/**
 * Open an isolated, ephemeral instance of the embedded storage engine.
 * Call {@link EmbeddedMemoryStorage.close} when the store is no longer needed.
 */
export class InMemoryStorageAdapter extends EmbeddedMemoryStorage implements CompleteMemoryStoragePort {
  constructor() {
    super({ dbPath: ':memory:' })
  }
}
