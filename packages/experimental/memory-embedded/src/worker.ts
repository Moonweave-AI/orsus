/**
 * Entry of the thread that owns the memory database, so that no SQLite statement runs on the Host's event loop.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/worker
 */

import { parentPort, receiveMessageOnPort, workerData } from 'node:worker_threads'
import { migrateLegacyMemorySqlite, type LegacyMigrationOptions } from './legacy-migration.ts'
import { createEmbeddedMemoryStorage, type EmbeddedMemoryStorage } from './storage.ts'
import {
  serializeFailure,
  type CallbackReply,
  type StorageRequest,
  type StorageThreadData,
  type StorageThreadMessage,
} from './worker-protocol.ts'

/** A callback of the running call failed on the Host, which holds the thrown value. */
class CallbackFailed extends Error {}

function serve(port: NonNullable<typeof parentPort>, data: StorageThreadData): void {
  const post = (message: StorageThreadMessage): void => { port.postMessage(message) }
  const flag = new Int32Array(data.flag)
  let storage: EmbeddedMemoryStorage
  try {
    storage = createEmbeddedMemoryStorage(data.options)
  } catch (error: unknown) {
    post({ type: 'open-failed', error: serializeFailure(error) })
    return
  }

  /** Ask the Host to run a function it kept, and wait for the answer inside the open transaction. */
  const callHost = (slot: number, args: readonly unknown[]): unknown => {
    Atomics.store(flag, 0, 0)
    post({ type: 'callback', slot, args })
    Atomics.wait(flag, 0, 0)
    const received = receiveMessageOnPort(data.replies)
    const reply = received?.message as CallbackReply | undefined
    if (reply?.ok !== true) throw new CallbackFailed('A memory storage callback failed on the Host.')
    return reply.value
  }

  const restoreArguments = (request: StorageRequest): unknown[] => {
    const args = [...request.args]
    request.functions.forEach((slot, index) => {
      const stub = (...callbackArgs: unknown[]): unknown => callHost(index, callbackArgs)
      args[slot.argument] = slot.property === undefined
        ? stub
        : { ...args[slot.argument] as Record<string, unknown>, [slot.property]: stub }
    })
    return args
  }

  const run = async (request: StorageRequest): Promise<unknown> => {
    if (request.method === '$close') {
      storage.close()
      return undefined
    }
    if (request.method === '$migrate') {
      const [sourcePath, options] = request.args as [string, LegacyMigrationOptions]
      return migrateLegacyMemorySqlite(sourcePath, storage, options)
    }
    const method: unknown = Reflect.get(storage, request.method)
    if (typeof method !== 'function') throw new TypeError(`Unknown memory storage operation: ${request.method}`)
    return await Reflect.apply(method, storage, restoreArguments(request))
  }

  port.on('message', (request: StorageRequest) => {
    void run(request).then(
      (value) => { post({ type: 'result', id: request.id, value }) },
      (error: unknown) => {
        post({
          type: 'failure',
          id: request.id,
          error: error instanceof CallbackFailed ? { ...serializeFailure(error), callback: true } : serializeFailure(error),
        })
      },
    )
  })
  post({ type: 'opened' })
}

if (parentPort !== null) serve(parentPort, workerData as StorageThreadData)
