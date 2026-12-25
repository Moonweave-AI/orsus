/** Private POSIX SSH helper; filesystem and process effects use the installed local providers. */
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { Context } from '@moonweaveai/cordis'
import { FsError, type FsTarget, type FsWriteIntent, type FsVersion } from '@moonweaveai/orsus-fs'
import { SandboxedFileSystem } from '@moonweaveai/orsus-fs-sandbox'
import type {} from '@moonweaveai/orsus-subprocess'
import { LocalSubprocessRuntime } from '@moonweaveai/orsus-subprocess-local'
import { LocalSandboxProvider } from '@moonweaveai/orsus-sandbox-local'
import { SandboxPolicyService } from '@moonweaveai/orsus-sandbox-policy'
import { SessionProjectionRegistry } from '@moonweaveai/orsus-session-projection'
import type { SandboxExecutionPolicy, SandboxPolicy } from '@moonweaveai/orsus-sandbox'
import { z } from 'zod'
import {
  HelperLease,
  RemoteOperationError,
  SSH_MAX_PROCESS_HANDLES,
  SSH_MAX_TEXT_STREAMS,
  SSH_PROTOCOL_VERSION,
  SshRpcPeer,
  editSchema,
  environmentSchema,
  intentSchema,
  policySchema,
  processIdSchema,
  remotePath,
  targetSchema,
  textStreamIdSchema,
  type SshTextStreamId,
} from '@moonweaveai/orsus-remote-helper'
import { RemoteProcesses } from './helper-processes.ts'

const MAX_FRAME_BYTES = 64 * 1024 * 1024
const MAX_TEXT_BYTES = 8 * 1024 * 1024
const object = z.object({}).strict()
const processIdRequest = z.object({ id: processIdSchema }).strict()
const textStreamIdRequest = z.object({ id: textStreamIdSchema }).strict()

async function services() {
  const ctx = new Context()
  const fibers = [await ctx.plugin(SessionProjectionRegistry)]
  fibers.push(await ctx.plugin(SandboxPolicyService, { mode: 'read-only', workspaceRoot: process.cwd() }))
  fibers.push(await ctx.plugin(SandboxedFileSystem, { cwd: process.cwd() }))
  fibers.push(await ctx.plugin(LocalSubprocessRuntime))
  fibers.push(await ctx.plugin(LocalSandboxProvider))
  return { ctx, close: async () => { for (const fiber of fibers.reverse()) await fiber.dispose() } }
}

/** The private helper's authenticated administrative streams and process lifetime. */
export interface SshHelperIo {
  /** Authenticated request bytes from the transport. */
  input: Readable
  /** Responses carried only by the transport's administrative output stream. */
  output: Writable
  /** Installed entry whose digest is compared by the client. */
  entryPath: string
  /** Whether the installed entry includes its own Node and worker runtime. */
  kind: 'node-script' | 'executable'
  /** Process termination joins the same cleanup as transport loss. */
  signal: AbortSignal
}

async function createSocketRoot(socketRoot?: string): Promise<string> {
  if (socketRoot === undefined) return mkdtemp('/tmp/orsus-ssh-')
  const trimmed = socketRoot.replace(/\/+$/u, '')
  if (!trimmed.startsWith('/') || trimmed.length === 0 || trimmed.includes('\0')) {
    throw new Error('SSH helper socketRoot must be an absolute POSIX directory other than "/"')
  }
  const segments = trimmed.slice(1).split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    throw new Error('SSH helper socketRoot must be a canonical POSIX directory path')
  }
  const info = await stat(trimmed)
  if (!info.isDirectory()) throw new Error('SSH helper socketRoot must be an existing directory')
  // Keep the session prefix short so nested Unix socket paths stay within POSIX sun_path limits.
  return mkdtemp(`${trimmed}/h-`)
}

/**
 * Run a helper until its channel closes or its client lease expires.
 * @param transport - private process streams, entry identity, and cancellation.
 */
export async function runSshHelper(transport: SshHelperIo): Promise<void> {
  if (process.platform !== 'linux' && process.platform !== 'darwin') throw new Error('SSH helper requires a POSIX host')
  transport.signal.throwIfAborted()
  const runtime = await services()
  const { ctx } = runtime
  let root: string | undefined
  let processes: RemoteProcesses | undefined
  const lifetime = new AbortController()
  const iterators = new Map<SshTextStreamId, { iterator: AsyncIterator<string>; controller: AbortController }>()
  let initialized = false
  let workspace = process.cwd()
  let cleanup: Promise<void> | undefined
  const isClosing = (): boolean => cleanup !== undefined
  const isInitialized = (): boolean => initialized
  const lease = new HelperLease(30_000, () => { peer.close(new Error('SSH helper client lease expired')) })
  const close = (): Promise<void> => {
    cleanup ??= (async () => {
      lease.stop()
      lifetime.abort(new Error('SSH helper is closing'))
      for (const record of iterators.values()) record.controller.abort(lifetime.signal.reason)
      await Promise.allSettled([...iterators.values()].map(async record => record.iterator.return?.()))
      iterators.clear()
      try { await processes?.close() }
      finally {
        try { await runtime.close() }
        finally {
          if (root !== undefined) await rm(root, { recursive: true, force: true })
        }
      }
    })()
    return cleanup
  }
  const policy = async (raw: unknown, signal: AbortSignal): Promise<SandboxExecutionPolicy> => {
    const parsed = policySchema.parse(raw)
    const target = await ctx.fs.resolve(parsed.workspaceRoot, { signal })
    return { ...parsed, workspaceRoot: ctx.fs.processPath(target) } as SandboxExecutionPolicy
  }
  const asTarget = (raw: unknown): FsTarget => targetSchema.parse(raw) as FsTarget
  const peer = new SshRpcPeer(transport.input, transport.output, MAX_FRAME_BYTES, 128, async (method, raw, requestSignal) => {
    const signal = AbortSignal.any([requestSignal, lifetime.signal])
    if (method === 'hello') {
      if (isInitialized()) throw new Error('SSH helper handshake already completed')
      if (isClosing()) throw new Error('SSH helper is not accepting operations')
      const input = z.object({
        protocol: z.literal(SSH_PROTOCOL_VERSION), workspace: remotePath, leaseMs: z.number().int().min(3000).max(600_000),
        bootstrapPath: remotePath.optional(), socketRoot: remotePath.optional(),
      }).strict().parse(raw)
      if (transport.kind === 'executable' && input.bootstrapPath !== undefined) throw new Error('Executable SSH helper uses its embedded PTC bootstrap')
      const hash = createHash('sha256').update(readFileSync(transport.entryPath)).digest('hex')
      const bootstrapHash = input.bootstrapPath === undefined
        ? undefined
        : createHash('sha256').update(readFileSync(input.bootstrapPath)).digest('hex')
      const resolvedWorkspace = ctx.fs.processPath(await ctx.fs.resolve(input.workspace, { signal }))
      if (isInitialized()) throw new Error('SSH helper handshake already completed')
      if (isClosing()) throw new Error('SSH helper is not accepting operations')
      signal.throwIfAborted()
      const createdRoot = await createSocketRoot(input.socketRoot)
      if (isInitialized() || isClosing() || signal.aborted) {
        await rm(createdRoot, { recursive: true, force: true })
        throw new Error(isInitialized() ? 'SSH helper handshake already completed' : 'SSH helper is not accepting operations')
      }
      root = createdRoot
      processes = new RemoteProcesses(ctx, createdRoot, SSH_MAX_PROCESS_HANDLES, 30_000)
      workspace = resolvedWorkspace
      initialized = true
      lease.touch(input.leaseMs)
      return {
        protocol: SSH_PROTOCOL_VERSION, hash,
        kind: transport.kind, platform: process.platform, nodeVersion: process.version, executable: process.execPath,
        root: createdRoot, workspace,
        ...(bootstrapHash === undefined ? {} : { bootstrapHash }),
      }
    }
    if (!isInitialized() || isClosing() || processes === undefined) throw new Error('SSH helper is not accepting operations')
    if (method === 'heartbeat') { object.parse(raw); lease.touch(); return null }
    if (method === 'close') { object.parse(raw); await close(); return null }
    if (method === 'process.prepare') return processes.prepare(raw)
    if (method === 'process.start') return processes.start(processIdRequest.parse(raw).id, signal)
    if (method === 'process.done') return processes.done(processIdRequest.parse(raw).id)
    if (method === 'process.wait') return processes.wait(processIdRequest.parse(raw).id, signal)
    if (method === 'process.terminate') { await processes.terminate(processIdRequest.parse(raw).id); return null }
    if (method === 'terminal.environment') { object.parse(raw); return ctx.subprocess.terminalEnvironment(signal) }
    if (method === 'terminal.resize') {
      const input = z.object({
        id: processIdSchema, cols: z.number().int().positive(), rows: z.number().int().positive(),
      }).strict().parse(raw)
      await processes.resizeTerminal(input.id, input.cols, input.rows)
      return null
    }
    if (method === 'terminal.write' || method === 'terminal.inspect' || method === 'terminal.activity' || method === 'terminal.signal') {
      const input = z.object({ id: processIdSchema, value: z.string().optional() }).strict().parse(raw)
      return processes.terminal(input.id, method === 'terminal.write' ? 'write' : method === 'terminal.inspect' ? 'inspect' : method === 'terminal.activity' ? 'activity' : 'signal', input.value)
    }
    if (method === 'executable') {
      const input = z.object({ command: z.string(), env: environmentSchema.optional() }).strict().parse(raw)
      const env = input.env === undefined ? undefined : Object.fromEntries(
        Object.entries(input.env).filter((entry): entry is [string, string] => entry[1] !== null),
      )
      try {
        return await ctx.subprocess.resolveExecutable(input.command, env, signal)
      } catch (error) {
        if (typeof error === 'object' && error !== null
          && 'name' in error && error.name === 'SubprocessExecutableNotFoundError'
          && 'message' in error && typeof error.message === 'string') {
          throw new RemoteOperationError(error.message, 'SUBPROCESS_EXECUTABLE_NOT_FOUND')
        }
        throw error
      }
    }
    if (method === 'sandbox') {
      const input = z.object({ argv: z.array(z.string()).min(1), policy: policySchema }).strict().parse(raw)
      const resolved = await policy(input.policy, signal)
      if (resolved.mode === 'danger-full-access') throw new Error('Unconfined argv does not need a sandbox wrapper')
      return ctx.sandbox.confine(input.argv, resolved as SandboxPolicy, signal)
    }
    if (method === 'fs.resolve' || method === 'fs.lstat') {
      const input = z.object({ path: z.string(), cwd: remotePath.optional() }).strict().parse(raw)
      return method === 'fs.resolve' ? ctx.fs.resolve(input.path, { cwd: input.cwd ?? workspace, signal }) : await ctx.fs.lstat(input.path, { cwd: input.cwd ?? workspace }, signal) ?? null
    }
    if (method === 'fs.stat' || method === 'fs.list' || method === 'fs.readText' || method === 'fs.stream') {
      const target = asTarget(z.object({ target: targetSchema }).strict().parse(raw).target)
      if (method === 'fs.stat') return await ctx.fs.stat(target, signal) ?? null
      if (method === 'fs.list') return ctx.fs.listDir(target, signal)
      if (method === 'fs.stream') {
        if (iterators.size >= SSH_MAX_TEXT_STREAMS) throw new Error('SSH text stream limit reached')
        const controller = new AbortController()
        const stream = await ctx.fs.streamText(target, AbortSignal.any([signal, controller.signal]))
        const iterator = stream[Symbol.asyncIterator]()
        try {
          signal.throwIfAborted()
          if (iterators.size >= SSH_MAX_TEXT_STREAMS) throw new Error('SSH text stream limit reached')
          const id = randomUUID() as SshTextStreamId
          iterators.set(id, { iterator, controller })
          return id
        } catch (error) {
          controller.abort(error)
          await iterator.return?.()
          throw error
        }
      }
      const stream = await ctx.fs.streamText(target, signal)
      let text = ''
      let bytes = 0
      for await (const chunk of stream) {
        bytes += Buffer.byteLength(chunk)
        if (bytes > MAX_TEXT_BYTES) throw new FsError('SSH whole-text transfer exceeds its bounded frame budget; use streaming', 'FS_TOO_LARGE')
        text += chunk
      }
      return text
    }
    if (method === 'fs.next' || method === 'fs.streamClose') {
      const { id } = textStreamIdRequest.parse(raw)
      const record = iterators.get(id)
      if (record === undefined) throw new Error('Unknown SSH text stream')
      if (method === 'fs.streamClose') {
        iterators.delete(id)
        record.controller.abort(new Error('SSH text stream closed'))
        await record.iterator.return?.()
        return null
      }
      const abort = (): void => { record.controller.abort(signal.reason) }
      signal.addEventListener('abort', abort, { once: true })
      try {
        signal.throwIfAborted()
        const next = await record.iterator.next()
        if (next.done) iterators.delete(id)
        return { done: next.done ?? false, value: next.done ? '' : next.value }
      } catch (error) {
        iterators.delete(id)
        record.controller.abort(error)
        await record.iterator.return?.()
        throw error
      } finally { signal.removeEventListener('abort', abort) }
    }
    if (method === 'fs.readBytes' || method === 'fs.readRange') {
      const input = z.object({
        target: targetSchema, maxBytes: z.number().int().nonnegative().optional(),
        offset: z.number().int().nonnegative().optional(), length: z.number().int().nonnegative().optional(),
      }).strict().parse(raw)
      const target = asTarget(input.target)
      const bytes = method === 'fs.readBytes'
        ? await ctx.fs.readBytes(target, signal, Math.min(z.number().int().nonnegative().parse(input.maxBytes), MAX_TEXT_BYTES))
        : await ctx.fs.readByteRange(target, {
          offset: z.number().int().nonnegative().parse(input.offset),
          length: z.number().int().nonnegative().max(MAX_TEXT_BYTES).parse(input.length),
        }, signal)
      return Buffer.from(bytes).toString('base64')
    }
    if (method === 'fs.write' || method === 'fs.edit') {
      const input = z.object({
        target: targetSchema, content: z.string().optional(), edit: editSchema.optional(),
        expected: z.union([intentSchema, z.object({ version: z.string() }).strict()]).optional(), policy: policySchema,
      }).strict().parse(raw)
      const target = asTarget(input.target)
      const resolved = await policy(input.policy, signal)
      if (method === 'fs.write') return ctx.fs.writeText(
        target, z.string().parse(input.content),
        input.expected === undefined ? undefined : intentSchema.parse(input.expected) as FsWriteIntent, signal, resolved,
      )
      return ctx.fs.editText(
        target, editSchema.parse(input.edit),
        input.expected === undefined
          ? undefined : z.object({ version: z.string() }).strict().parse(input.expected) as { version: FsVersion },
        signal, resolved,
      )
    }
    if (method === 'fs.writeBytes' || method === 'fs.mkdir' || method === 'fs.rename' || method === 'fs.delete') {
      const enforceRemotePolicy = async (
        candidate: FsTarget,
        rawPolicy: unknown,
      ): Promise<{ root: FsTarget; resolvedPolicy: SandboxExecutionPolicy }> => {
        const resolvedPolicy = await policy(rawPolicy, signal)
        const root = await ctx.fs.resolve(resolvedPolicy.workspaceRoot, { signal })
        if (resolvedPolicy.mode === 'read-only') {
          throw new FsError(`cannot mutate "${candidate.displayPath}": denied under read-only mode`, 'FS_SANDBOX_DENIED')
        }
        if (resolvedPolicy.mode === 'workspace-write' && !ctx.fs.contains(root, candidate)) {
          throw new FsError(`cannot mutate "${candidate.displayPath}": outside workspace root`, 'FS_SANDBOX_DENIED')
        }
        return { root, resolvedPolicy }
      }
      if (method === 'fs.writeBytes') {
        const input = z.object({ target: targetSchema, data: z.base64(), policy: policySchema }).strict().parse(raw)
        const target = asTarget(input.target)
        await enforceRemotePolicy(target, input.policy)
        const bytes = Buffer.from(input.data, 'base64')
        if (bytes.length > MAX_FRAME_BYTES) throw new FsError('SSH byte upload exceeds frame budget', 'FS_TOO_LARGE')
        const path = ctx.fs.processPath(target)
        const before = await ctx.fs.stat(target, signal)
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, bytes)
        const after = await ctx.fs.stat(target, signal)
        return { operation: before === undefined ? 'create' : 'update', version: after?.version ?? 'unknown', bytes: bytes.length }
      }
      if (method === 'fs.mkdir') {
        const input = z.object({ target: targetSchema, recursive: z.boolean().optional(), policy: policySchema }).strict().parse(raw)
        const target = asTarget(input.target)
        await enforceRemotePolicy(target, input.policy)
        await mkdir(ctx.fs.processPath(target), { recursive: input.recursive ?? true })
        return { target: await ctx.fs.resolve(ctx.fs.processPath(target), { signal }) }
      }
      if (method === 'fs.rename') {
        const input = z.object({ from: targetSchema, to: targetSchema, policy: policySchema }).strict().parse(raw)
        const from = asTarget(input.from)
        const to = asTarget(input.to)
        const { root } = await enforceRemotePolicy(from, input.policy)
        await enforceRemotePolicy(to, input.policy)
        if (from.targetKey === root.targetKey || to.targetKey === root.targetKey) {
          throw new FsError('cannot rename the workspace root itself', 'FS_SANDBOX_DENIED')
        }
        await mkdir(dirname(ctx.fs.processPath(to)), { recursive: true })
        await rename(ctx.fs.processPath(from), ctx.fs.processPath(to))
        return { target: await ctx.fs.resolve(ctx.fs.processPath(to), { signal }) }
      }
      const input = z.object({ target: targetSchema, recursive: z.boolean().optional(), policy: policySchema }).strict().parse(raw)
      const target = asTarget(input.target)
      const { root } = await enforceRemotePolicy(target, input.policy)
      if (target.targetKey === root.targetKey) {
        throw new FsError('cannot delete the workspace root itself', 'FS_SANDBOX_DENIED')
      }
      await rm(ctx.fs.processPath(target), { recursive: input.recursive ?? false, force: false })
      return { deleted: true }
    }
    throw new Error(`Unknown SSH helper operation: ${method}`)
  })
  const closed = Promise.withResolvers<undefined>()
  peer.once('closed', () => {
    void close().catch(() => {})
    closed.resolve(undefined)
  })
  const onAbort = (): void => { peer.close(new Error('SSH helper transport was terminated')) }
  transport.signal.addEventListener('abort', onAbort, { once: true })
  if (transport.signal.aborted) onAbort()
  else lease.touch()
  try { await closed.promise; await close() }
  finally { transport.signal.removeEventListener('abort', onAbort) }

}
