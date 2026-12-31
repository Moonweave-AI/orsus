/**
 * Binding of a shared remote-helper connection to the lifetime of one handle.
 * @module @moonweaveai/orsus-experimental-environment/connection-gate
 */

import {
  isConnectionLoss,
  RemoteHelperTransportError,
  type RemoteHelperConnection as HelperConnection,
} from '@moonweaveai/orsus-remote-helper'
import { z } from 'zod'

/**
 * Helper operations that change nothing, so a session that ends before the answer lets them run again. A prepared
 * process belongs to its session and ends with it.
 */
const REPEATABLE: ReadonlySet<string> = new Set([
  'fs.resolve', 'fs.stat', 'fs.lstat', 'fs.list', 'fs.readText', 'fs.readBytes', 'fs.readRange', 'fs.stream', 'process.prepare',
])
/** Operations whose answer names something that lives only as long as the session: a process or a text stream. */
const OPENING: ReadonlySet<string> = new Set(['process.prepare', 'fs.stream'])
/** Operations on such a process or text stream. */
const ON_OPENED = /^(?:process\.|terminal\.(?!environment$)|fs\.(?:next|streamClose)$)/u

/**
 * Wrap a helper connection so a handle (a lease or a provider connection) cannot use it after the
 * handle ends: `ptcLaunch`, `request()`, and `connectStream()` call `assertOpen()` first, so they
 * throw or reject with whatever it throws, and `dispose()` runs `close` instead of tearing down the
 * shared transport. `ready` is the helper's own settled-once promise and is not gated.
 * @param helper - connection owned by the provider or transport.
 * @param assertOpen - throws once the handle has ended.
 * @param close - releases the handle; idempotent.
 * @returns a gated connection with the same methods as `helper`.
 */
export function gateHelperConnection(
  helper: HelperConnection,
  assertOpen: () => void,
  close: () => Promise<void>,
): HelperConnection {
  return {
    get ready() { return helper.ready },
    get ptcLaunch() {
      assertOpen()
      return helper.ptcLaunch
    },
    request: async (method, params, result, signal, wait) => {
      assertOpen()
      return helper.request(method, params, result, signal, wait)
    },
    connectStream: async (endpoint, signal) => {
      assertOpen()
      return helper.connectStream(endpoint, signal)
    },
    dispose: close,
  }
}

/**
 * A helper connection that always uses the one `read` returns now, so that a handle and everything bound to it
 * keep working after the environment restarts and a new connection replaces the old one.
 * @param read - the current connection.
 * @returns a connection forwarding to it.
 */
export function followHelperConnection(read: () => HelperConnection): HelperConnection {
  return {
    get ready() { return read().ready },
    get ptcLaunch() { return read().ptcLaunch },
    request: (method, params, result, signal, wait) => read().request(method, params, result, signal, wait),
    connectStream: (endpoint, signal) => read().connectStream(endpoint, signal),
    dispose: () => read().dispose(),
  }
}

/** The helper sessions of one instance, as its provider keeps them. */
export interface HelperSessions {
  /** @returns the open session, or `undefined` once it was lost. */
  current(): HelperConnection | undefined
  /**
   * Open a session, starting whatever it needs; concurrent callers share one attempt.
   * @param signal - ends this caller's wait.
   * @returns the open session.
   */
  open(signal?: AbortSignal): Promise<HelperConnection>
  /**
   * Bring back what the computer lost while its session stayed open, such as its network relay. It runs before every
   * operation except those on a process or text stream that is already open.
   * @param signal - ends this caller's wait.
   */
  prepare?(signal?: AbortSignal): Promise<void>
}

/**
 * A helper connection that outlives its sessions: a session ends when the computer sleeps, the container engine
 * restarts, or its pipe breaks, and the next operation then opens a new one. An operation that was under way when the
 * session ended fails, unless it changes nothing; it then runs once more on the new session. Processes and text
 * streams belong to the session that opened them: operations on them never reach a later session.
 * @param first - open session the connection starts with.
 * @param sessions - the instance's sessions.
 * @returns the connection; it owns no session, so `dispose()` does nothing.
 */
export function reopeningHelperConnection(first: HelperConnection, sessions: HelperSessions): HelperConnection {
  let latest = first
  let opened = new Set<string>()
  const session = async (signal: AbortSignal | undefined): Promise<HelperConnection> => {
    await sessions.prepare?.(signal)
    const now = sessions.current() ?? await sessions.open(signal)
    if (now !== latest) opened = new Set()
    latest = now
    return now
  }
  const note = (method: string, answer: unknown, used: HelperConnection): void => {
    const id = OPENING.has(method) ? idOf(answer) : undefined
    if (id !== undefined && used === latest) opened.add(id)
  }
  return {
    // The facts of an ended session stay true: a new one runs the same helper in the same workspace.
    get ready() { return latest.ready },
    get ptcLaunch() { return latest.ptcLaunch },
    request: async (method, params, result, signal, wait) => {
      const onOpened = !OPENING.has(method) && ON_OPENED.test(method)
      if (onOpened) {
        const id = idOf(params)
        if (id === undefined || sessions.current() !== latest || !opened.has(id)) throw interrupted(method, undefined)
      }
      const used = onOpened ? latest : await session(signal)
      try {
        const answer = await used.request(method, params, result, signal, wait)
        note(method, answer, used)
        return answer
      } catch (error: unknown) {
        if (signal?.aborted === true || !isConnectionLoss(error)) throw error
        if (!REPEATABLE.has(method)) throw interrupted(method, error)
        const next = await session(signal)
        const answer = await next.request(method, params, result, signal, wait)
        note(method, answer, next)
        return answer
      }
    },
    connectStream: async (endpoint, signal) => {
      const used = sessions.current()
      if (used === undefined || used !== latest) throw interrupted('process.start', undefined)
      return await used.connectStream(endpoint, signal)
    },
    dispose: () => Promise.resolve(),
  }
}

const openedSchema = z.object({ id: z.string() })

function idOf(value: unknown): string | undefined {
  return openedSchema.safeParse(value).data?.id
}

/** What a person and a model can do about an operation that the lost session left without an answer. */
function interrupted(method: string, cause: unknown): RemoteHelperTransportError {
  const process = method.startsWith('process.') || method.startsWith('terminal.')
  return new RemoteHelperTransportError(process
    ? 'The connection to the computer was interrupted, and the running command ended with it. The next command connects again.'
    : 'The connection to the computer was interrupted before it answered. The next operation connects again; check first whether this one took effect.',
  'TRANSPORT_DISCONNECTED', cause === undefined ? undefined : { cause })
}
