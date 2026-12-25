/** Accepted settings replace native ownership before another query can use old account grants. */
import { expect, it, vi } from 'vitest'
import { openService, type Config } from '../src/index.ts'
import { MessageRuntime } from '../src/runtime.ts'
import { NativeRequestError } from '../src/rust-client.ts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

it('keeps disabled settings editable and replaces the runtime before changed-scope reads', async () => {
  const config: Config = { runtimeEnabled: false, home: ':memory:', accountIds: ['a'], conversationIds: [] }
  const opened: { closed: number }[] = []
  const factory = vi.fn((spec: Config) => {
    const service = openService(spec)
    const counter = { closed: 0 }
    const close = service.close.bind(service)
    vi.spyOn(service, 'close').mockImplementation(() => { counter.closed++; close() })
    opened.push(counter)
    return service
  })
  const runtime = new MessageRuntime(() => config, factory)
  try {
    await runtime.prepare()
    expect(factory).not.toHaveBeenCalled()
    await expect(runtime.call({ role: 'query', method: 'get_messages', params: {} })).rejects.toThrow('disabled')
    config.runtimeEnabled = true
    await runtime.call({ role: 'query', method: 'get_messages', params: {} })
    expect(factory).toHaveBeenCalledTimes(1)
    config.accountIds = ['b']
    await runtime.call({ role: 'query', method: 'get_messages', params: {} })
    expect(opened[0]?.closed).toBe(1)
    expect(factory).toHaveBeenLastCalledWith(expect.objectContaining({ accountIds: ['b'] }))
    config.runtimeEnabled = false
    await runtime.prepare()
    expect(opened[1]?.closed).toBe(1)
  } finally { await runtime.close() }
  await expect(runtime.call({ role: 'query', method: 'get_messages', params: {} })).rejects.toThrow('closing')
})

it('closes the previous authorized runtime when replacement configuration fails and can recover', async () => {
  const config: Config = { runtimeEnabled: true, home: ':memory:', accountIds: ['a'], conversationIds: [] }
  const previous = openService(config)
  const closed = vi.spyOn(previous, 'close')
  const factory = vi.fn().mockReturnValueOnce(previous).mockImplementation(openService)
  const runtime = new MessageRuntime(() => config, factory)
  try {
    await runtime.prepare()
    config.home = '/not-opened'
    config.accountIds = ['b']
    await expect(runtime.prepare()).rejects.toThrow('verified native')
    expect(closed).toHaveBeenCalledOnce()
    await expect(runtime.call({ role: 'query', method: 'get_messages', params: {} })).rejects.toThrow('verified native')
    expect(factory).toHaveBeenCalledTimes(1)
    config.home = ':memory:'
    await expect(runtime.call({ role: 'query', method: 'get_messages', params: {} })).resolves.toMatchObject({ items: [] })
  } finally { await runtime.close() }
})

it('bounds admitted work using the configured native request limit', async () => {
  const config: Config = { runtimeEnabled: false, home: '/not-opened', accountIds: [], conversationIds: [],
    native: { executable: '/not-opened/message-service', sha256: '0'.repeat(64), timeoutMs: 1000, maxInflight: 1, stopTimeoutMs: 1000 },
  }
  const runtime = new MessageRuntime(() => config, openService)
  try {
    const first = runtime.prepare()
    await expect(runtime.prepare()).rejects.toThrow('request limit')
    await first
    await runtime.prepare()
  } finally { await runtime.close() }
})

it('retries a failed runtime independently of browser reads and stops its supervision timer on disposal', async () => {
  const { supervise } = await import('../src/supervision.ts')
  const config: Config = { runtimeEnabled: true, home: ':memory:', accountIds: ['a'], conversationIds: [] }
  const factory = vi.fn().mockImplementationOnce(() => { throw new Error('synthetic connection failure') }).mockImplementation(openService)
  const runtime = new MessageRuntime(() => config, factory)
  const lifetime = new AbortController()
  const report = vi.fn()
  let monitor: Promise<void> | undefined
  try {
    await expect(runtime.prepare()).rejects.toThrow('synthetic connection failure')
    await expect(runtime.call({ role: 'query', method: 'get_messages', params: {} })).rejects.toThrow('unavailable')
    expect(factory).toHaveBeenCalledTimes(1)
    monitor = supervise(runtime, () => ({ checkIntervalMs: 5, retryIntervalMs: 5 }), lifetime.signal, report, false)
    await expect.poll(() => report.mock.calls.length).toBe(1)
    expect(report).toHaveBeenCalledWith(true)
    await expect(runtime.call({ role: 'query', method: 'get_messages', params: {} })).resolves.toMatchObject({ items: [] })
    expect(factory).toHaveBeenCalledTimes(2)
  } finally {
    lifetime.abort()
    const closing = runtime.close()
    try { await monitor } finally { await closing }
  }
})

it.skipIf(process.platform === 'win32')('keeps a responsive native owner after a rejected health request', async () => {
  const { createHash } = await import('node:crypto')
  const { mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises')
  const { managedProcesses } = await import('./processes.ts')
  const home = await mkdtemp(join(tmpdir(), 'messages-responsive-'))
  const owner = await managedProcesses()
  const executable = join(home, 'fixture.mjs')
  const launched = join(home, 'launches')
  const script = '#!/usr/bin/env node\n' +
    'import {appendFileSync} from "node:fs";\n' +
    `appendFileSync(${JSON.stringify(launched)},"launch\\n");\n` +
    'let pending=Buffer.alloc(0);process.stdin.on("data",chunk=>{pending=Buffer.concat([pending,chunk]);' +
    'while(pending.length>=4&&pending.length>=4+pending.readUInt32BE(0)){' +
    'const n=pending.readUInt32BE(0),r=JSON.parse(pending.subarray(4,4+n));pending=pending.subarray(4+n);' +
    'const reply={jsonrpc:"2.0",id:r.id};if(r.method==="capture_list")reply.error={code:-32000,message:"result_too_large"};' +
    'else reply.result=r.method==="handshake"?{protocol_version:1,storage:"sqlcipher",methods:["query"],epoch:"11111111-1111-4111-8111-111111111111"}:{sources:[]};' +
    'const b=Buffer.from(JSON.stringify(reply)),h=Buffer.alloc(4);h.writeUInt32BE(b.length);process.stdout.write(Buffer.concat([h,b]));}});\n'
  await writeFile(executable, script, { mode: 0o700 })
  const config: Config = { runtimeEnabled: true, home, accountIds: ['a'], conversationIds: [],
    native: { executable, sha256: createHash('sha256').update(script).digest('hex'), timeoutMs: 20_000, maxInflight: 4, stopTimeoutMs: 1000 } }
  const runtime = new MessageRuntime(() => config, openService, owner.processes)
  try {
    await runtime.prepare()
    await expect(runtime.probe()).resolves.toBe(true)
    await expect(runtime.probe()).resolves.toBe(true)
    await expect(runtime.control('capture_list', {})).rejects.toMatchObject({ code: 'result_too_large' })
    await expect(runtime.control('capture_list', {})).rejects.toBeInstanceOf(NativeRequestError)
    expect(await readFile(launched, 'utf8')).toBe('launch\n')
  } finally { await runtime.close(); await owner.close(); await rm(home, { recursive: true, force: true }) }
})
