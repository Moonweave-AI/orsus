import { createHash } from 'node:crypto'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { managedProcesses } from './processes.ts'
import { RustClient } from '../src/rust-client.ts'
import { NativeMessageService } from '../src/native-service.ts'

const binary = process.env.CANTILUNE_MESSAGE_SERVICE_TEST_BINARY

it.skipIf(process.platform === 'win32').each(['exit', 'malformed', 'timeout'] as const)('contains sidecar startup %s and finishes cleanup', async (mode) => {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-native-failure-'))
  let owner: Awaited<ReturnType<typeof managedProcesses>> | undefined
  try {
    owner = await managedProcesses()
    const executable = join(root, 'fixture.mjs')
    const script = '#!/usr/bin/env node\n' + (mode === 'exit'
      ? 'process.exit(1)\n'
      : mode === 'malformed'
        ? 'process.stdin.once("data",()=>{process.stdout.write(Buffer.from([0,0,0,1,123]));});process.stdin.resume();\n'
        : 'process.stdin.resume();\n')
    await writeFile(executable, script, { mode: 0o700 })
    const result = RustClient.start({ executable, sha256: createHash('sha256').update(script).digest('hex'), home: root, accounts: ['a'], conversations: [], timeoutMs: mode === 'timeout' ? 500 : 5000, maxInflight: 1, stopTimeoutMs: 1000 }, owner.processes)
    await expect(result).rejects.toThrow(mode === 'exit' ? 'closed' : mode === 'malformed' ? 'invalid_reply' : 'timeout')
  } finally {
    await owner?.close()
    await rm(root, { recursive: true, force: true })
  }
}, 10_000)

it.skipIf(binary === undefined || process.platform === 'win32')('connects TS Host to the real SQLCipher/OS-credential sidecar and awaits teardown', async () => {
  if (binary === undefined) throw new Error('native fixture executable required')
  const root = await mkdtemp(join(tmpdir(), 'cantilune-native-messages-'))
  let client: RustClient | undefined
  let owner: Awaited<ReturnType<typeof managedProcesses>> | undefined
  try {
    owner = await managedProcesses()
    const executable = join(root, 'native-fixture')
    const quoted = "'" + binary.replaceAll("'", "'\\''") + "'"
    const script = `#!/bin/sh\nexec ${quoted} "$@" --ephemeral-test-credentials\n`
    await writeFile(executable, script, { mode: 0o700 })
    const options = { executable, sha256: createHash('sha256').update(script).digest('hex'), home: join(root, 'store'), accounts: ['authorized'], conversations: [], timeoutMs: 10_000, maxInflight: 4, stopTimeoutMs: 5_000 }
    await expect(RustClient.start({ ...options, sha256: '0'.repeat(64) }, owner.processes)).rejects.toThrow('hash_mismatch')
    client = await RustClient.start(options, owner.processes)
    await expect(client.query('ingest', {})).rejects.toThrow('scope_denied')
    await expect(client.query('get_messages', { account: 'other', limit: 10 })).rejects.toThrow('request_failed')
    await client.control('ingest', { account: 'authorized', source: 'synthetic', cursor: '1', messages: [{ platform: 'synthetic', account: 'authorized', conversation: 'c', native_id: '9007199254740993', sender: 's', text: 'native IPC test', occurred_at: '2026-11-03T00:00:00Z' }] })
    await expect(client.query('get_messages', { account: 'authorized', limit: 10 })).resolves.toMatchObject({ items: [{ text: 'native IPC test', native_id: '9007199254740993' }] })
    await client.close()
    await expect(client.query('get_messages', { account: 'authorized', limit: 10 })).rejects.toThrow('closed')
  } finally {
    await client?.close()
    await owner?.close()
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)

it.skipIf(binary === undefined || process.platform === 'win32')('runs the native plugin adapter with conversation authorization', async () => {
  if (binary === undefined) throw new Error('native fixture executable required')
  const root = await mkdtemp(join(tmpdir(), 'cantilune-native-adapter-'))
  let service: NativeMessageService | undefined
  let owner: Awaited<ReturnType<typeof managedProcesses>> | undefined
  try {
    owner = await managedProcesses()
    const executable = join(root, 'native-fixture')
    const quoted = "'" + binary.replaceAll("'", "'\\''") + "'"
    const script = `#!/bin/sh\nexec ${quoted} "$@" --ephemeral-test-credentials\n`
    await writeFile(executable, script, { mode: 0o700 })
    service = await NativeMessageService.start({ executable, sha256: createHash('sha256').update(script).digest('hex'), home: join(root, 'store'), accounts: ['a', 'b'], timeoutMs: 10_000, maxInflight: 1, stopTimeoutMs: 5000 }, ['visible'], { sources: [], processes: owner.processes })
    const expectedCapabilities: unknown = expect.arrayContaining([{ platform: 'import', os: process.platform, arch: process.arch, state: 'available', reason: 'Host settings can import Cantilune version 1 text JSONL archives into paused authorized accounts; this does not expand original-source coverage.' }])
    await expect(service.call({ role: 'query', method: 'get_capabilities', params: {} })).resolves.toMatchObject({
      storage: 'sqlcipher', capabilities: expectedCapabilities,
    })
    await service.control('ingest', { account: 'a', source: 'synthetic', cursor: '1', messages: ['visible'].map(conversation => ({ platform: 'import', account: 'a', conversation, native_id: conversation, sender: 's', text: '中文消息', occurred_at: '2026-11-03T00:00:00Z' })) })
    await expect(service.control('ingest', { account: 'a', source: 'synthetic', cursor: '2', messages: [{ platform: 'import', account: 'a', conversation: 'hidden', native_id: 'hidden', sender: 's', text: 'private', occurred_at: '2026-11-03T00:00:00Z' }] })).rejects.toThrow('request_failed')
    await expect(service.call({ role: 'query', method: 'get_messages', params: {} })).resolves.toMatchObject({ accounts: [{ items: [{ conversationId: 'visible' }] }, { items: [] }] })
    await expect(service.call({ role: 'query', method: 'search_messages', params: { query: '中文' } })).resolves.toMatchObject({ accounts: [{ items: [{ content: '中文消息' }] }, { items: [] }] })
    await expect(service.call({ role: 'query', method: 'list_conversations', params: {} })).resolves.toMatchObject({ accounts: [{ items: [{ conversationId: 'visible', messageCount: 1 }] }, { items: [] }] })
    await expect(service.call({ role: 'query', method: 'get_messages', params: { conversationId: 'hidden' } })).rejects.toThrow('outside the authorized scope')
    await expect(service.call({ role: 'query', method: 'get_messages', params: { accountId: 'a' } })).rejects.toThrow('belongs to the host')
    for (const account of ['a', 'b']) {
      await service.control('ingest', { account, source: `context-test-${account}`, cursor: '1', messages: [{ platform: 'import', account, conversation: 'visible', native_id: 'context', sender: 's', text: `context-${account}`, occurred_at: '2026-11-03T01:00:00Z' }] })
      const records = await service.control('capture_changes', { account, after_offset: '0' })
      if (typeof records !== 'object' || records === null || !('message_ids' in records) || !Array.isArray(records.message_ids)) throw new Error('missing capture IDs')
      for (const messageId of records.message_ids) {
        if (typeof messageId !== 'string') throw new Error('invalid capture ID')
        await expect(service.call({ role: 'query', method: 'get_context', params: { messageId, limit: 1 } })).resolves.toMatchObject({ accounts: [{ items: [{ accountId: account, messageId }] }] })
      }
    }
    const latest = await service.call({ role: 'query', method: 'get_messages', params: { order: 'desc', conversationId: 'visible', limit: 1 } }) as { accounts: { accountId: string; nextCursor: string | null; items: { nativeId: string }[] }[] }
    expect(latest.accounts[0]?.items[0]?.nativeId).toBe('context')
    const cursor = latest.accounts[0]?.nextCursor
    expect(typeof cursor).toBe('string')
    await expect(service.call({ role: 'query', method: 'get_messages', params: { order: 'desc', conversationId: 'visible', limit: 1, cursor } })).resolves.toMatchObject({ accounts: [{ accountId: 'a', items: [{ nativeId: 'visible' }], hasMore: false }] })
    await expect(service.call({ role: 'query', method: 'get_messages', params: { order: 'asc', conversationId: 'visible', limit: 1, cursor } })).rejects.toThrow()
    await expect(service.call({ role: 'query', method: 'get_context', params: { messageId: 'missing' } })).rejects.toThrow('message_context_unavailable')
    await expect(service.call({ role: 'control', method: 'ingest', params: {} })).rejects.toThrow('host management')
  } finally { await service?.close(); await rm(root, { recursive: true, force: true }) }
}, 30_000)

it.skipIf(process.platform === 'win32')('joins a descendant that survives the native protocol process termination', async () => {
  const { readFile } = await import('node:fs/promises')
  const root = await mkdtemp(join(tmpdir(), 'cantilune-native-descendants-'))
  let owner: Awaited<ReturnType<typeof managedProcesses>> | undefined
  try {
    owner = await managedProcesses()
    const executable = join(root, 'fixture.mjs')
    const pidFile = join(root, 'child.pid')
    const script = '#!/usr/bin/env node\n' +
      'import {spawn} from "node:child_process"; import {writeFileSync} from "node:fs";\n' +
      'const child=spawn(process.execPath,["-e","process.on(\\"SIGTERM\\",()=>{});setInterval(()=>{},1000)"],{stdio:"ignore"});\n' +
      `writeFileSync(${JSON.stringify(pidFile)},String(child.pid),{mode:0o600});process.stdin.resume();\n`
    await writeFile(executable, script, { mode: 0o700 })
    await expect(RustClient.start({ executable, sha256: createHash('sha256').update(script).digest('hex'), home: root, accounts: ['a'], conversations: [], timeoutMs: 3000, maxInflight: 1, stopTimeoutMs: 100 }, owner.processes)).rejects.toThrow('timeout')
    const pid = Number(await readFile(pidFile, 'utf8'))
    const absent = () => {
      try { process.kill(pid, 0); return false }
      catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return true; throw error }
    }
    await expect.poll(absent, { timeout: 5000 }).toBe(true)
  } finally { await owner?.close(); await rm(root, { recursive: true, force: true }) }
}, 10000)

it.skipIf(binary === undefined || process.platform === 'win32')('automatically reconnects the native SQLCipher process and preserves committed messages after a crash', async () => {
  if (binary === undefined) throw new Error('native fixture executable required')
  const { MessageRuntime } = await import('../src/runtime.ts')
  const { openService } = await import('../src/index.ts')
  const { supervise } = await import('../src/supervision.ts')
  const root = await mkdtemp(join(tmpdir(), 'cantilune-native-recovery-'))
  const lifetime = new AbortController()
  let owner: Awaited<ReturnType<typeof managedProcesses>> | undefined
  let runtime: InstanceType<typeof MessageRuntime> | undefined
  let monitoring: Promise<void> | undefined
  try {
    owner = await managedProcesses()
    const executable = join(root, 'native-fixture')
    const quoted = "'" + binary.replaceAll("'", "'\\''") + "'"
    const script = `#!/bin/sh\nexec ${quoted} "$@" --ephemeral-test-credentials\n`
    await writeFile(executable, script, { mode: 0o700 })
    runtime = new MessageRuntime(() => ({ runtimeEnabled: true, home: join(root, 'store'), accountIds: ['a'], conversationIds: [], native: { executable, sha256: createHash('sha256').update(script).digest('hex'), timeoutMs: 10000, maxInflight: 4, stopTimeoutMs: 1000 } }), openService, owner.processes)
    const current = runtime
    await current.prepare()
    await current.control('ingest', { account: 'a', source: 'synthetic', cursor: '1', messages: [{ platform: 'import', account: 'a', conversation: 'c', native_id: '1', sender: 's', text: 'synthetic crash recovery', occurred_at: '2026-11-03T00:00:00Z' }] })
    const before = JSON.stringify(await current.control('fixture_identity', {}))
    await expect(current.control('fixture_crash', {})).rejects.toThrow('closed')
    monitoring = supervise(current, () => ({ checkIntervalMs: 50, retryIntervalMs: 50 }), lifetime.signal, () => {}, true)
    await expect.poll(async () => {
      try { return JSON.stringify(await current.control('fixture_identity', {})) !== before } catch { return false }
    }, { timeout: 15000 }).toBe(true)
    await expect(current.call({ role: 'query', method: 'get_messages', params: {} })).resolves.toMatchObject({ accounts: [{ items: [{ content: 'synthetic crash recovery' }] }] })
    await expect(current.control('capture_audit', { account: 'a' })).resolves.toMatchObject({ messages: 1, revisions: 1, duplicate_versions: 0, redundant_revisions: 0 })
  } finally {
    lifetime.abort()
    const closing = runtime?.close()
    try { await monitoring } finally { await closing; await owner?.close(); await rm(root, { recursive: true, force: true }) }
  }
}, 30000)

it.skipIf(process.platform === 'win32')('keeps background startup noninteractive and limits explicit authorization to verified executable bytes', async () => {
  const { readFile } = await import('node:fs/promises')
  const root = await mkdtemp(join(tmpdir(), 'cantilune-credential-policy-'))
  let owner: Awaited<ReturnType<typeof managedProcesses>> | undefined
  try {
    owner = await managedProcesses()
    const executable = join(root, 'fixture.mjs')
    const observed = join(root, 'arguments.json')
    const script = '#!/usr/bin/env node\nimport {writeFileSync} from "node:fs";\n' +
      `writeFileSync(${JSON.stringify(observed)},JSON.stringify(process.argv.slice(2)));\n` +
      'process.stdin.once("data",data=>{const request=JSON.parse(data.subarray(4).toString());' +
      'const payload=Buffer.from(JSON.stringify({jsonrpc:"2.0",id:request.id,result:{protocol_version:1,storage:"sqlcipher",methods:["query"],epoch:"00000000-0000-4000-8000-000000000001"}}));' +
      'const header=Buffer.alloc(4);header.writeUInt32BE(payload.length);process.stdout.write(Buffer.concat([header,payload]));});process.stdin.resume();\n'
    await writeFile(executable, script, { mode: 0o700 })
    const options = { executable, sha256: createHash('sha256').update(script).digest('hex'), home: root,
      accounts: ['a'], conversations: [], timeoutMs: 5000, maxInflight: 1, stopTimeoutMs: 1000 }
    const client = await RustClient.start(options, owner.processes)
    await client.close()
    expect(JSON.parse(await readFile(observed, 'utf8'))).not.toContain('--authorize-credentials')
    await RustClient.authorize(options, owner.processes, new AbortController().signal)
    expect(JSON.parse(await readFile(observed, 'utf8'))).toContain('--authorize-credentials')
    await expect(RustClient.authorize({ ...options, sha256: '0'.repeat(64) }, owner.processes, new AbortController().signal)).rejects.toThrow('hash_mismatch')
  } finally {
    await owner?.close()
    await rm(root, { recursive: true, force: true })
  }
})
