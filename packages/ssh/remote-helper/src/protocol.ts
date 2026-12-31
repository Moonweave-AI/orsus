/** Bounded, versioned requests between an SSH client and its private remote helper. */

import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { Readable, Writable } from 'node:stream'
import { z } from 'zod'
import type { Branded } from '@moonweaveai/orsus-brand'

/** Wire version shared by the installed helper and client package. */
export const SSH_PROTOCOL_VERSION = 2

/** Maximum prepared or running process handles owned by one helper. */
export const SSH_MAX_PROCESS_HANDLES = 128
/** Maximum open text iterators owned by one helper. */
export const SSH_MAX_TEXT_STREAMS = 128

const managementLimits = {
  heartbeat: 1,
  close: 1,
  'process.terminate': SSH_MAX_PROCESS_HANDLES,
  'fs.streamClose': SSH_MAX_TEXT_STREAMS,
} as const
type RequestClass = 'ordinary' | keyof typeof managementLimits

function requestClass(method: string): RequestClass {
  switch (method) {
    case 'heartbeat': case 'close': case 'process.terminate': case 'fs.streamClose': return method
    // All other private operations share the configured request budget.
    default: return 'ordinary'
  }
}

const errorSchema = z.object({ name: z.string(), message: z.string(), code: z.string().optional() }).strict()
type SshRpcRequestId = Branded<'SshRpcRequestId'>
const requestIdSchema = z.string().transform((value): SshRpcRequestId => value as SshRpcRequestId)
const frameSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('request'), id: requestIdSchema, method: z.string(), params: z.unknown() }).strict(),
  z.object({ type: z.literal('result'), id: requestIdSchema, value: z.unknown() }).strict(),
  z.object({ type: z.literal('error'), id: requestIdSchema, error: errorSchema }).strict(),
  z.object({ type: z.literal('cancel'), id: requestIdSchema }).strict(),
])
type Frame = z.infer<typeof frameSchema>
type RequestHandler = (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>

function operationError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

/** Machine-readable failure codes for remote-helper transport, stream, and framing errors. */
export type RemoteHelperTransportErrorCode =
  | 'TRANSPORT_DISCONNECTED'
  | 'TRANSPORT_PROTOCOL_ERROR'
  | 'TRANSPORT_STREAM_FAILED'
  | 'TRANSPORT_TIMEOUT'
  | 'TRANSPORT_CAPACITY'
  | 'TRANSPORT_CANCELLED'
  | 'TRANSPORT_INVALID_PATH'

/** Structured failure raised by a remote-helper transport, stream authenticator, or framing peer. */
export class RemoteHelperTransportError extends Error {
  /**
   * Construct a typed transport or framing failure.
   * @param message - operator- and caller-visible failure summary without Host filesystem paths.
   * @param code - stable discriminant identifying the failure class.
   * @param options - optional underlying cause preserved for diagnostics.
   */
  constructor(
    message: string,
    readonly code: RemoteHelperTransportErrorCode,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'RemoteHelperTransportError'
  }
}

/**
 * Whether an operation failed because its helper session ended. Everything the session ran ended with it, and a new
 * session knows none of its processes.
 * @param error - failure of a helper operation.
 * @returns `true` when the error or one of its causes is a lost connection.
 */
export function isConnectionLoss(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof RemoteHelperTransportError && cause.code === 'TRANSPORT_DISCONNECTED') return true
  }
  return false
}

/** A remote error retains its typed filesystem or sandbox code. */
export class RemoteOperationError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message)
    this.name = 'RemoteOperationError'
  }
}

/** The peer owns pending calls and rejects ambiguous operations on connection loss; it never replays requests. */
export class SshRpcPeer extends EventEmitter {
  private readonly pending = new Map<SshRpcRequestId, {
    resolve(value: unknown): void
    reject(error: Error): void
    requestClass: RequestClass
  }>()
  private readonly active = new Map<SshRpcRequestId, { controller: AbortController; requestClass: RequestClass }>()
  private writeTail = Promise.resolve()
  private queuedBytes = 0
  private failure: Error | undefined

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    private readonly maxFrameBytes: number,
    private readonly maxPending: number,
    private readonly handler?: RequestHandler,
    private readonly label = 'SSH',
  ) {
    super()
    input.on('error', (error) => { this.close(error) })
    output.on('error', (error) => { this.close(error) })
    output.on('close', () => { this.close() })
    void this.readFrames().catch((error: unknown) => { this.close(operationError(error)) })
  }

  /**
   * Send one request and validate its response before exposing it to the caller.
   * @param method - the private helper operation.
   * @param params - JSON request fields.
   * @param schema - validation for the remote response.
   * @param signal - cancellation without rollback of remote effects.
   * @returns the validated response or a transport/remote-operation rejection.
   */
  async request<T>(method: string, params: unknown, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted()
    if (this.failure !== undefined) throw this.failure
    const kind = requestClass(method)
    if (this.atCapacity(kind, this.pending.values())) {
      throw new RemoteHelperTransportError(`${this.label} helper pending request limit reached`, 'TRANSPORT_CAPACITY')
    }
    const id = randomUUID() as SshRpcRequestId
    const result = Promise.withResolvers<unknown>()
    void result.promise.catch(() => {})
    this.pending.set(id, { ...result, requestClass: kind })
    const abort = (): void => {
      // Keep the credit until the remote handler replies; cancellation does
      // not mean its resource cleanup has finished.
      result.reject(new RemoteHelperTransportError(
        `${this.label} operation cancelled; a completed remote mutation is not rolled back`,
        'TRANSPORT_CANCELLED',
      ))
      void this.send({ type: 'cancel', id }).catch(() => {})
    }
    signal?.addEventListener('abort', abort, { once: true })
    try {
      void this.send({ type: 'request', id, method, params }).catch((error: unknown) => {
        this.pending.delete(id)
        result.reject(operationError(error))
      })
      return schema.parse(await result.promise)
    } finally {
      signal?.removeEventListener('abort', abort)
    }
  }

  /**
   * Fail pending operations and abort remote handlers without claiming rollback.
   * @param error - the transport failure reported to all pending operations.
   */
  close(
    error: Error = new RemoteHelperTransportError(
      `${this.label} connection lost; remote operation outcome and cleanup are unknown`,
      'TRANSPORT_DISCONNECTED',
    ),
  ): void {
    if (this.failure !== undefined) return
    this.failure = error
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
    for (const { controller } of this.active.values()) controller.abort(error)
    this.active.clear()
    this.input.destroy()
    this.output.destroy()
    this.emit('closed', error)
  }

  private async send(frame: Frame): Promise<void> {
    if (this.failure !== undefined) return Promise.reject(this.failure)
    const body = Buffer.from(JSON.stringify(frame))
    if (body.length > this.maxFrameBytes || this.queuedBytes + body.length + 4 > this.maxFrameBytes * 2) {
      return Promise.reject(new RemoteHelperTransportError(
        `${this.label} helper frame or write queue limit exceeded`,
        'TRANSPORT_CAPACITY',
      ))
    }
    const header = Buffer.alloc(4)
    header.writeUInt32BE(body.length)
    const bytes = Buffer.concat([header, body])
    this.queuedBytes += bytes.length
    const write = this.writeTail.then(async () => {
      if (this.failure !== undefined) throw this.failure
      if (!this.output.write(bytes)) await new Promise<void>((resolve, reject) => {
        const cleanup = (): void => {
          this.output.off('drain', drained)
          this.off('closed', closed)
        }
        const drained = (): void => { cleanup(); resolve() }
        const closed = (error: Error): void => { cleanup(); reject(error) }
        this.output.once('drain', drained)
        this.once('closed', closed)
        if (this.failure !== undefined) closed(this.failure)
      })
    })
    this.writeTail = write.catch((error: unknown) => { this.close(operationError(error)) })
    return write.finally(() => { this.queuedBytes -= bytes.length })
  }

  private async readFrames(): Promise<void> {
    const header = Buffer.alloc(4)
    let headerBytes = 0
    let payload: Buffer | undefined
    let payloadBytes = 0
    for await (const raw of this.input) {
      const chunk: Buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array)
      let offset = 0
      while (offset < chunk.length) {
        if (payload === undefined) {
          const count = Math.min(4 - headerBytes, chunk.length - offset)
          chunk.copy(header, headerBytes, offset, offset + count)
          headerBytes += count
          offset += count
          if (headerBytes < 4) continue
          const size = header.readUInt32BE(0)
          if (size === 0 || size > this.maxFrameBytes) {
            throw new RemoteHelperTransportError(
              `${this.label} helper sent an invalid frame length; remote operation outcome and cleanup are unknown`,
              'TRANSPORT_PROTOCOL_ERROR',
            )
          }
          payload = Buffer.alloc(size)
          payloadBytes = 0
        }
        const count = Math.min(payload.length - payloadBytes, chunk.length - offset)
        chunk.copy(payload, payloadBytes, offset, offset + count)
        payloadBytes += count
        offset += count
        if (payloadBytes === payload.length) {
          let frame: Frame
          try {
            frame = frameSchema.parse(JSON.parse(payload.toString('utf8')))
          } catch (error) {
            throw new RemoteHelperTransportError(
              `${this.label} helper sent an invalid frame; remote operation outcome and cleanup are unknown`,
              'TRANSPORT_PROTOCOL_ERROR',
              { cause: error },
            )
          }
          payload = undefined
          headerBytes = 0
          this.receive(frame)
        }
      }
    }
    throw new RemoteHelperTransportError(
      headerBytes > 0 || payload !== undefined
        ? `${this.label} helper disconnected during a frame; remote operation outcome and cleanup are unknown`
        : `${this.label} helper disconnected; remote operation outcome and cleanup are unknown`,
      'TRANSPORT_DISCONNECTED',
    )
  }

  private receive(frame: Frame): void {
    if (frame.type === 'result' || frame.type === 'error') {
      const pending = this.pending.get(frame.id)
      if (pending === undefined) return // A cancelled request can still complete remotely.
      this.pending.delete(frame.id)
      if (frame.type === 'result') pending.resolve(frame.value)
      else pending.reject(new RemoteOperationError(frame.error.message, frame.error.code))
      return
    }
    if (frame.type === 'cancel') {
      this.active.get(frame.id)?.controller.abort(
        new RemoteHelperTransportError(`${this.label} caller cancelled the operation`, 'TRANSPORT_CANCELLED'),
      )
      return
    }
    const kind = requestClass(frame.method)
    if (this.handler === undefined || this.active.has(frame.id) || this.atCapacity(kind, this.active.values())) {
      throw new RemoteHelperTransportError(
        `${this.label} helper received an unexpected or excessive request; remote operation outcome and cleanup are unknown`,
        'TRANSPORT_PROTOCOL_ERROR',
      )
    }
    const controller = new AbortController()
    this.active.set(frame.id, { controller, requestClass: kind })
    void this.handler(frame.method, frame.params, controller.signal).then(
      value => this.send({ type: 'result', id: frame.id, value: value ?? null }),
      (error: unknown) => {
        const detail = operationError(error)
        const code = 'code' in detail && typeof detail.code === 'string' ? detail.code : undefined
        return this.send({ type: 'error', id: frame.id, error: {
          name: detail.name, message: detail.message, ...(code === undefined ? {} : { code }),
        } })
      },
    ).catch((error: unknown) => { this.close(operationError(error)) })
      .finally(() => { this.active.delete(frame.id) })
  }

  private atCapacity(kind: RequestClass, requests: Iterable<{ requestClass: RequestClass }>): boolean {
    const limit = kind === 'ordinary' ? this.maxPending : managementLimits[kind]
    let count = 0
    for (const request of requests) if (request.requestClass === kind) count++
    return count >= limit
  }
}
