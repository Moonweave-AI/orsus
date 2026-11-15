/**
 * Client for external A2A agents named in the config. Results are always marked untrusted.
 * @module @moonweaveai/dsh-experimental-a2a/client
 */

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Config, PeerConfig } from './config.ts'
import type { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { A2aError } from './errors.ts'
import { A2A_PROTOCOL_VERSION, A2A_TASK_STATES, type A2aTask } from './types.ts'

/** What an external agent returned. The text is data from outside the deployment and carries no authority. */
export interface PeerTaskResult {
  readonly trust: 'untrusted'
  readonly task: A2aTask
}

/** A message to send to a peer. */
export interface PeerMessage {
  /** Message text. */
  readonly text: string
  /** Continue this task, when the peer already created it. */
  readonly taskId?: string | undefined
  /** Continue this conversation, when the peer already opened it. */
  readonly contextId?: string | undefined
}

/** Who asks for a peer call. */
export interface PeerCallOptions {
  /** Resident on whose behalf the call is made; the authorizer judges its autonomy cap. */
  readonly actor?: ResidentId | undefined
  /** Aborts the peer HTTP request. The peer timeout still applies. */
  readonly signal?: AbortSignal | undefined
}

/** One outbound peer call as the authorizer sees it. */
export interface PeerCallRequest {
  /** Configured peer name. */
  readonly peer: string
  /** JSON-RPC method that would be sent. */
  readonly operation: 'SendMessage' | 'GetTask' | 'CancelTask'
  /** Resident on whose behalf the call is made, when the caller names one. */
  readonly actor?: ResidentId | undefined
}

/**
 * Decide whether an outbound peer call may leave the process. Runs before any credential lookup or request.
 * @param request - the call.
 * @returns `undefined` to allow, or the reason text to deny.
 */
export type PeerAuthorizer = (request: PeerCallRequest) => string | undefined

/**
 * Service of calls to configured external A2A agents.
 * Every call passes the authorizer first; a denied call sends no request and throws `peer-denied`.
 * The plugin's authorizer denies calls of a resident under an autonomy cap (`ctx.autonomyCaps`).
 */
export interface A2aPeerClient {
  /**
   * Send one message to a peer.
   * @param peer - name of a configured peer.
   * @param message - text and optional continuation.
   * @param options - calling resident.
   * @returns the task the peer returned.
   * @throws A2aError `peer-denied`, `peer-unknown`, `peer-credential-missing`, `peer-unreachable`, `peer-rejected`,
   *   or `peer-response-invalid`.
   */
  sendMessage(peer: string, message: PeerMessage, options?: PeerCallOptions): Promise<PeerTaskResult>
  /**
   * Read one task from a peer.
   * @param peer - name of a configured peer.
   * @param taskId - task id the peer returned.
   * @param options - calling resident.
   * @returns the task.
   * @throws A2aError as {@link A2aPeerClient.sendMessage} does.
   */
  getTask(peer: string, taskId: string, options?: PeerCallOptions): Promise<PeerTaskResult>
  /**
   * Ask a peer to cancel one task.
   * @param peer - name of a configured peer.
   * @param taskId - task id the peer returned.
   * @param options - calling resident.
   * @returns the task after the request.
   * @throws A2aError as {@link A2aPeerClient.sendMessage} does.
   */
  cancelTask(peer: string, taskId: string, options?: PeerCallOptions): Promise<PeerTaskResult>
}

/** Same-process dependencies of the client. */
export interface PeerClientDeps {
  /** HTTP transport. */
  readonly fetch: typeof fetch
  /** Environment that holds peer bearer tokens. */
  readonly env: Readonly<Record<string, string | undefined>>
  /** Message id source. */
  readonly createId?: () => string
  /** Authorizer run before every call. Absent allows every call. */
  readonly authorize?: PeerAuthorizer
}

const partSchema = z.object({ text: z.string().optional() }).loose()
const messageSchema = z.object({ parts: z.array(partSchema) }).loose()
const taskSchema = z.object({
  id: z.string().min(1),
  contextId: z.string().min(1),
  status: z.object({
    state: z.enum(A2A_TASK_STATES),
    timestamp: z.string().optional(),
    message: messageSchema.optional(),
  }),
  artifacts: z.array(z.object({ artifactId: z.string(), parts: z.array(partSchema) })).optional(),
  history: z.array(z.object({ messageId: z.string(), role: z.string(), parts: z.array(partSchema) })).optional(),
})
const responseSchema = z.object({
  jsonrpc: z.literal('2.0'),
  result: z.object({ task: taskSchema }).or(taskSchema).optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
})

/** Client of the configured peers. */
export class A2aPeers implements A2aPeerClient {
  private readonly peers: ReadonlyMap<string, PeerConfig>

  /**
   * @param config - peers and transport limits.
   * @param deps - transport, environment, and id source.
   */
  constructor(
    private readonly config: Pick<Config, 'peers' | 'peerTimeoutMs' | 'peerMaxResponseBytes'>,
    private readonly deps: PeerClientDeps,
  ) {
    this.peers = new Map(config.peers.map(peer => [peer.name, peer]))
  }

  sendMessage(peer: string, message: PeerMessage, options?: PeerCallOptions): Promise<PeerTaskResult> {
    return this.call(peer, 'SendMessage', options, {
      message: {
        messageId: (this.deps.createId ?? randomUUID)(),
        role: 'ROLE_USER',
        parts: [{ text: message.text, mediaType: 'text/plain' }],
        ...message.taskId === undefined ? {} : { taskId: message.taskId },
        ...message.contextId === undefined ? {} : { contextId: message.contextId },
      },
      configuration: { returnImmediately: true },
    })
  }

  getTask(peer: string, taskId: string, options?: PeerCallOptions): Promise<PeerTaskResult> {
    return this.call(peer, 'GetTask', options, { id: taskId })
  }

  cancelTask(peer: string, taskId: string, options?: PeerCallOptions): Promise<PeerTaskResult> {
    return this.call(peer, 'CancelTask', options, { id: taskId })
  }

  private async call(
    name: string,
    method: PeerCallRequest['operation'],
    options: PeerCallOptions | undefined,
    params: unknown,
  ): Promise<PeerTaskResult> {
    const denied = this.deps.authorize?.({ peer: name, operation: method, actor: options?.actor })
    if (denied !== undefined) throw new A2aError('peer-denied', `The call to peer ${name} is not allowed: ${denied}`)
    const peer = this.peers.get(name)
    if (peer === undefined) throw new A2aError('peer-unknown', `No peer is configured with the name ${name}.`)
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'accept': 'application/json',
      'a2a-version': A2A_PROTOCOL_VERSION,
    }
    if (peer.bearerTokenEnv !== undefined) {
      const token = this.deps.env[peer.bearerTokenEnv]
      if (token === undefined || token === '') {
        throw new A2aError('peer-credential-missing', `Environment variable ${peer.bearerTokenEnv} holds no token for peer ${name}.`)
      }
      headers['authorization'] = `Bearer ${token}`
    }
    let response: Response
    try {
      response = await this.deps.fetch(peer.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        redirect: 'error',
        signal: options?.signal === undefined
          ? AbortSignal.timeout(this.config.peerTimeoutMs)
          : AbortSignal.any([options.signal, AbortSignal.timeout(this.config.peerTimeoutMs)]),
      })
    } catch (error: unknown) {
      throw new A2aError('peer-unreachable', `Peer ${name} could not be reached (${error instanceof Error ? error.name : 'failure'}).`)
    }
    if (!response.ok) throw new A2aError('peer-rejected', `Peer ${name} answered HTTP ${response.status}.`)
    const body = await readLimited(response, this.config.peerMaxResponseBytes, name)
    return { trust: 'untrusted', task: parseTask(body, name) }
  }
}

/**
 * Read a response body up to a byte limit.
 * @param response - peer response.
 * @param limit - largest accepted body in bytes.
 * @param peer - peer name for the failure text.
 * @returns the body text.
 * @throws A2aError `peer-response-invalid` when the body exceeds the limit, `peer-unreachable` when reading it fails.
 */
async function readLimited(response: Response, limit: number, peer: string): Promise<string> {
  const reader = response.body?.getReader()
  if (reader === undefined) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) {
        await reader.cancel()
        throw new A2aError('peer-response-invalid', `Peer ${peer} sent a response over ${limit} bytes.`)
      }
      chunks.push(value)
    }
  } catch (error: unknown) {
    if (error instanceof A2aError) throw error
    // A body that fails mid-read is a transport failure; the stream error can carry peer text.
    throw new A2aError('peer-unreachable', `Peer ${peer} failed while sending its response.`)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Validate a JSON-RPC response that should carry a task.
 * @param body - response text.
 * @param peer - peer name for the failure text.
 * @returns the task, with text parts only.
 * @throws A2aError `peer-rejected` when the peer returned a JSON-RPC error, `peer-response-invalid` otherwise on a bad body.
 */
function parseTask(body: string, peer: string): A2aTask {
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    // JSON.parse rejects a body that is not JSON; the failure below names the peer.
    throw new A2aError('peer-response-invalid', `Peer ${peer} did not return JSON.`)
  }
  const parsed = responseSchema.safeParse(json)
  if (!parsed.success) throw new A2aError('peer-response-invalid', `Peer ${peer} returned a malformed response.`)
  if (parsed.data.error !== undefined) {
    throw new A2aError('peer-rejected', `Peer ${peer} returned error ${parsed.data.error.code}: ${parsed.data.error.message.slice(0, 200)}`)
  }
  const result = parsed.data.result
  if (result === undefined) throw new A2aError('peer-response-invalid', `Peer ${peer} returned neither result nor error.`)
  const task = 'task' in result ? result.task : result
  const textParts = (parts: readonly { text?: string | undefined }[]): { text: string }[] =>
    parts.flatMap(part => part.text === undefined ? [] : [{ text: part.text }])
  return {
    id: task.id,
    contextId: task.contextId,
    status: {
      state: task.status.state,
      timestamp: task.status.timestamp ?? '',
      ...task.status.message === undefined ? {} : {
        message: { messageId: `${task.id}-status`, role: 'ROLE_AGENT', parts: textParts(task.status.message.parts) },
      },
    },
    ...task.artifacts === undefined ? {} : {
      artifacts: task.artifacts.map(artifact => ({ artifactId: artifact.artifactId, parts: textParts(artifact.parts) })),
    },
    ...task.history === undefined ? {} : {
      history: task.history.map(item => ({
        messageId: item.messageId,
        role: item.role === 'ROLE_USER' ? 'ROLE_USER' as const : 'ROLE_AGENT' as const,
        parts: textParts(item.parts),
      })),
    },
  }
}
