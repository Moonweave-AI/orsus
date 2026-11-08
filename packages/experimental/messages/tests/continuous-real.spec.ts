/** Opt-in acquisition through the shipped Host adapter. Logs contain counters only, never source messages. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { expect, it } from 'vitest'
import { wechatProcessIdentity } from './live-process.ts'
import { managedProcesses } from './processes.ts'
import { NativeMessageService } from '../src/native-service.ts'
import type { WeChatSourceConfig } from '../src/capture-types.ts'

const enabled = process.env.CANTILUNE_MESSAGE_LIVE_TEST === '1'
const required = (key: string) => {
  const value = process.env[key]
  if (value === undefined || value === '') throw new Error(`live acquisition configuration missing: ${key}`)
  return value
}
function counters(value: unknown) {
  if (typeof value !== 'object' || value === null || !('messages' in value) || typeof value.messages !== 'number'
    || !('revisions' in value) || typeof value.revisions !== 'number'
    || !('latest_offset' in value) || typeof value.latest_offset !== 'string'
    || !('duplicate_versions' in value) || typeof value.duplicate_versions !== 'number'
    || !('redundant_revisions' in value) || typeof value.redundant_revisions !== 'number') throw new Error('invalid acquisition counters')
  return { messages: value.messages, revisions: value.revisions, offset: value.latest_offset,
    duplicate: value.duplicate_versions, redundant: value.redundant_revisions }
}
function captureState(value: unknown) {
  if (typeof value !== 'object' || value === null || !('sources' in value) || !Array.isArray(value.sources)) return undefined
  const first: unknown = value.sources[0]
  if (typeof first !== 'object' || first === null || !('status' in first)) return undefined
  const status = first.status
  return typeof status === 'object' && status !== null && 'state' in status && typeof status.state === 'string' ? status.state : undefined
}
function visible(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || !('accounts' in value) || !Array.isArray(value.accounts)) return false
  const first: unknown = value.accounts[0]
  if (typeof first !== 'object' || first === null || !('items' in first) || !Array.isArray(first.items)) return false
  const item: unknown = first.items[0]
  return typeof item === 'object' && item !== null && 'platform' in item && item.platform === 'wechat'
}

function createdId(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || !('message_ids' in value) || !Array.isArray(value.message_ids)) return undefined
  const id: unknown = value.message_ids[0]
  return typeof id === 'string' ? id : undefined
}
function contextContains(value: unknown, id: string): boolean {
  if (typeof value !== 'object' || value === null || !('accounts' in value) || !Array.isArray(value.accounts)) return false
  return value.accounts.some((account: unknown) => {
    if (typeof account !== 'object' || account === null || !('items' in account) || !Array.isArray(account.items)) return false
    return account.items.some((item: unknown) => typeof item === 'object' && item !== null && 'messageId' in item && item.messageId === id)
  })
}

it.skipIf(!enabled)('automatically acquires a real new WeChat message, exposes it to queries, and resumes without duplication', async () => {
  const wechatBefore = await wechatProcessIdentity()
  const executable = required('CANTILUNE_MESSAGE_SERVICE_TEST_BINARY')
  const reader = required('CANTILUNE_MESSAGE_LIVE_READER')
  const root = required('CANTILUNE_MESSAGE_LIVE_ROOT')
  const home = required('CANTILUNE_MESSAGE_LIVE_HOME')
  const account = basename(dirname(root))
  const options = { executable, sha256: createHash('sha256').update(await readFile(executable)).digest('hex'), home, accounts: [account], timeoutMs: 30000, maxInflight: 4, stopTimeoutMs: 10000 }
  const source: WeChatSourceConfig = { id: 'live-wechat', enabled: true, root, accountId: account, readerExecutable: reader, readerSha256: createHash('sha256').update(await readFile(reader)).digest('hex'), intervalMs: 5000, timeoutMs: 180000, checkIntervalMs: 100, maxTextBytes: 65536, batchRows: 100, batchBytes: 131072 }
  let service: NativeMessageService | undefined
  let owner: Awaited<ReturnType<typeof managedProcesses>> | undefined
  try {
    owner = await managedProcesses()
    service = await NativeMessageService.start(options, [], { sources: [source], processes: owner.processes })
    const current = service
    await expect.poll(async () => captureState(await current.control('capture_list', {})), { timeout: 200000, interval: 500 }).toBe('waiting')
    const before = counters(await current.control('capture_audit', { account }))
    expect(before.messages > 0).toBe(true)
    expect(visible(await current.call({ role: 'query', method: 'get_messages', params: { limit: 1 } }))).toBe(true)
    console.info('LIVE_WECHAT_READY_FOR_NEW_MESSAGE', { storedMessages: before.messages, revisions: before.revisions })
    let newId: string | undefined
    await expect.poll(async () => { newId = createdId(await current.control('capture_changes', { account, after_offset: before.offset })); return newId !== undefined }, { timeout: 180000, interval: 1000 }).toBe(true)
    if (newId === undefined) throw new Error('new source record was not acquired')
    expect(contextContains(await current.call({ role: 'query', method: 'get_context', params: { messageId: newId, limit: 1 } }), newId)).toBe(true)
    const after = counters(await current.control('capture_audit', { account }))
    expect(after.revisions - before.revisions >= after.messages - before.messages).toBe(true)
    await current.close()
    service = undefined
    service = await NativeMessageService.start(options, [], { sources: [source], processes: owner.processes })
    const restarted = service
    await expect.poll(async () => captureState(await restarted.control('capture_list', {})), { timeout: 200000, interval: 500 }).toBe('waiting')
    expect(await wechatProcessIdentity()).toBe(wechatBefore)
    const resumed = counters(await restarted.control('capture_audit', { account }))
    expect(resumed.messages >= after.messages).toBe(true)
    expect(resumed.duplicate).toBe(0)
    expect(resumed.redundant).toBe(0)
    expect(contextContains(await restarted.call({ role: 'query', method: 'get_context', params: { messageId: newId, limit: 1 } }), newId)).toBe(true)
    expect(visible(await restarted.call({ role: 'query', method: 'get_messages', params: { limit: 1 } }))).toBe(true)
    await restarted.control('capture_pause', { source_id: source.id })
    expect(captureState(await restarted.control('capture_list', {}))).toBe('paused')
    console.info('LIVE_WECHAT_ACQUISITION_VERIFIED', { before, after, resumed })
  } finally { await service?.close() }
}, 600000)
