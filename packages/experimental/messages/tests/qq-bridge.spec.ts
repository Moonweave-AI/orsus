/** Local bridge events are acknowledged only after the native journal accepts them. */
import { createServer } from 'node:net'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { QQBridgeCapture } from '../src/qq-bridge.ts'

it.each(['device', 'mention'])('retries an uncommitted %s message and waits for collection to stop', async (scenario) => {
  const home = await mkdtemp(join(tmpdir(), 'qq-bridge-'))
  const socket = join(home, 'rpc.sock')
  const cursors: number[] = []
  const mediaDownloads = { submitted: 3, rejected: 1, expired: 0, callbackWithPath: 1, callbackWithoutPath: 0, pending: 1 }
  let attempts = 0
  let closing = false
  const server = createServer((connection) => {
    connection.on('error', (error) => {
      if (!closing) throw error
    })
    connection.once('data', (data) => {
      const value: unknown = JSON.parse(data.toString())
      if (value === null || typeof value !== 'object') throw new Error('invalid_request')
      const request = value as Record<string, unknown>
      let result: unknown
      if (request.method === 'status') result = { account: '123', events: 1, epoch: 'test-epoch', mediaDownloads, faults: 1 }
      else if (request.method === 'ack') result = { acknowledged: true }
      else if (request.method === 'contacts') result = { info: { changedList: [] } }
      else {
        if (typeof request.after !== 'number') throw new Error('invalid_cursor')
        cursors.push(request.after)
        result = request.after === 0 ? [{ id: 1, message: {
          chatType: scenario === 'device' ? 8 : 2, sendStatus: 2, peerUid: 'device', senderUin: '123',
          msgSeq: '5', msgId: '6', msgTime: '1700000000', sendNickName: '昵称', sendMemberName: '群名片', sendRemarkName: '备注',
          elements: [{ elementType: 1, textElement: scenario === 'device'
            ? { content: 'fixture' } : { content: `display-name-${cursors.length}`, atType: 2, atNtUid: 'u_stable' } }],
        } }] : []
      }
      connection.end(JSON.stringify({ result }) + '\n')
    })
  })
  await new Promise<void>(resolve => server.listen(socket, resolve))
  const capture = new QQBridgeCapture({ enabled: true, account: '123', socket,
    intervalMs: 10, requestTimeoutMs: 1000, responseBytes: 65536, historyPages: 2 }, {
    directoryMetadata: true,
    async control(method, params) {
      if (method === 'directory_upsert') {
        expect(params.entries).toMatchObject([{ sender: '123', nickname: '昵称', remark: '备注', member_name: '群名片' }])
        return { updated: 1 }
      }
      if (method === 'source_checkpoints') return { sources: [] }
      expect(method).toBe('ingest')
      expect(params.account).toBe('123')
      expect(params.messages).toMatchObject([{
        conversation: scenario === 'device' ? 'qq:device:device' : 'qq:group:device', native_id: '5:6',
        text: scenario === 'device' ? 'fixture' : '@u_stable',
      }])
      if (++attempts === 1) throw new Error('simulated_commit_failure')
      return { committed: true }
    },
  }, [])
  try {
    await expect.poll(() => cursors.includes(1)).toBe(true)
    expect(attempts).toBe(2)
    expect(capture.health().mediaDownloads).toEqual(mediaDownloads)
    expect(capture.health()).toMatchObject({ state: 'error', error: 'qq_bridge_capture_gap', observations: 1 })
    expect(cursors.slice(0, 2)).toEqual([0, 0])
    closing = true
    await capture.close()
    expect(capture.health().state).toBe('paused')
  } finally {
    closing = true
    await capture.close()
    await new Promise<void>((resolve, reject) => server.close((error) => { if (error) reject(error); else resolve() }))
    await rm(home, { recursive: true })
  }
})

it('resumes recent-message catchup across restart while older history has a separate cursor', async () => {
  const { createHash } = await import('node:crypto')
  const home = await mkdtemp(join(tmpdir(), 'qq-catchup-'))
  const socket = join(home, 'rpc.sock')
  const peer = { chatType: 1, peerUid: 'peer' }
  const source = 'qq-local-history-' + createHash('sha256').update(JSON.stringify(['123', peer])).digest('hex')
  const recent = source + '-recent'
  const saved = new Map([[source, '20'], [recent, JSON.stringify({ high: '100' })]])
  const records = new Map<string, string>()
  const deliveries = new Map<string, number>()
  let historyRequests = 0
  let latest = 120
  let closing = false
  const server = createServer((connection) => {
    connection.on('error', (error) => { if (!closing) throw error })
    connection.once('data', (data) => {
      const request = JSON.parse(data.toString()) as Record<string, unknown>
      let result: unknown
      if (request.method === 'status') result = { account: '123', events: 0, epoch: 'epoch' }
      else if (request.method === 'events') result = []
      else if (request.method === 'ack') result = { acknowledged: true }
      else if (request.method === 'contacts') result = { info: { changedList: [{ ...peer, msgSeq: String(latest) }] } }
      else {
        historyRequests++
        const upper = request.before === '0' ? latest : Number(request.before) - 1
        result = { result: 0, msgList: Array.from({ length: Math.min(5, Math.max(upper, 0)) }, (_, index) => {
          const seq = String(upper - index)
          return { chatType: 1, sendStatus: 2, peerUid: 'peer', senderUin: '123', msgSeq: seq, msgId: seq,
            msgTime: '1700000000', elements: [{ elementType: 1, textElement: { content: `message-${seq}` } }] }
        }) }
      }
      connection.end(JSON.stringify({ result }) + '\n')
    })
  })
  await new Promise<void>(resolve => server.listen(socket, resolve))
  const start = () => new QQBridgeCapture({ enabled: true, account: '123', socket,
    intervalMs: 10, requestTimeoutMs: 1000, responseBytes: 65536, historyPages: 1 }, {
    async control(method, params) {
      if (method === 'source_checkpoints') return { sources: [...saved].map(([sourceId, checkpoint]) => ({ sourceId, checkpoint })) }
      if (!Array.isArray(params.messages) || typeof params.source !== 'string' || typeof params.cursor !== 'string') throw new Error('invalid_ingest')
      for (const value of params.messages) {
        const message = value as { native_id: string; text: string }
        if (records.has(message.native_id)) expect(records.get(message.native_id)).toBe(message.text)
        records.set(message.native_id, message.text)
        deliveries.set(message.native_id, (deliveries.get(message.native_id) ?? 0) + 1)
      }
      saved.set(params.source, params.cursor)
      return { committed: true }
    },
  }, [])
  let capture = start()
  try {
    await expect.poll(() => saved.get(recent)).not.toBe(JSON.stringify({ high: '100' }))
    closing = true
    await capture.close()
    await expect.poll(() => new Promise<number>((resolve, reject) => {
      server.getConnections((error, count) => { if (error) reject(error); else resolve(count) })
    })).toBe(0)
    latest = 130
    closing = false
    capture = start()
    await expect.poll(() => saved.get(recent)).toBe(JSON.stringify({ high: '130' }))
    for (let seq = 101; seq <= 130; seq++) expect(records.get(`${seq}:${seq}`)).toBe(`message-${seq}`)
    await expect.poll(() => saved.get(source)).toBe('complete')
    await capture.close()
    const completed = new Map(deliveries)
    const completedRequests = historyRequests
    capture = start()
    await expect.poll(() => capture.health().state).toBe('waiting')
    expect(deliveries).toEqual(completed)
    expect(historyRequests).toBe(completedRequests)
    expect([...deliveries.values()].every(count => count === 1)).toBe(true)
  } finally {
    closing = true
    await capture.close()
    await new Promise<void>((resolve, reject) => server.close((error) => { if (error) reject(error); else resolve() }))
    await rm(home, { recursive: true })
  }
})

it('commits the history cursor after a rejected download and recovers the attachment after restart', async () => {
  const home = await mkdtemp(join(tmpdir(), 'qq-media-recovery-'))
  const socket = join(home, 'bridge.sock')
  const path = join(home, 'picture.jpg')
  const bytes = Buffer.from([255, 216, 255, 1])
  const peer = { chatType: 1, peerUid: 'peer' }
  const saved = new Map<string, string>()
  const mediaStates = new Map<string, boolean>()
  let requested = false
  let downloads = 0
  let cached = false
  let sequence = '1'
  const server = createServer((connection) => {
    connection.on('error', () => {})
    connection.once('data', (data) => {
      const request: unknown = JSON.parse(data.toString())
      if (typeof request !== 'object' || request === null || !('method' in request)) throw new Error('invalid_request')
      let result: unknown
      switch (request.method) {
        case 'status': result = { account: '123', events: 0, epoch: 'epoch' }; break
        case 'events': result = []; break
        case 'ack': result = { acknowledged: true }; break
        case 'contacts': result = { info: { changedList: [peer] } }; break
        case 'downloadMedia':
          downloads++
          requested = true
          connection.end(JSON.stringify(cached ? { result: { state: 'available', path } } : { error: 'request_failed' }) + '\n')
          return
        case 'history':
          result = { result: 0, msgList: !('before' in request) || request.before !== '0' ? [] : [{
            ...peer, sendStatus: 2, senderUin: '123', msgSeq: sequence, msgId: sequence, msgTime: '1700000000',
            elements: [{ elementId: 'pic', media: {
              kind: 'image', name: 'picture.jpg', path: cached ? path : '', size: bytes.length,
              md5: createHash('md5').update(bytes).digest('hex'),
            } }],
          }] }
          break
      }
      connection.end(JSON.stringify({ result }) + '\n')
    })
  })
  await new Promise<void>(resolve => server.listen(socket, resolve))
  const start = () => new QQBridgeCapture({
    enabled: true, account: '123', socket, intervalMs: 10, requestTimeoutMs: 1000,
    responseBytes: 65536, historyPages: 1, media: { roots: [home], maxBytes: 1024 },
  }, {
    mediaChunks: true,
    async control(method, params) {
      if (method === 'source_checkpoints') return { sources: [...saved].map(([sourceId, checkpoint]) => ({ sourceId, checkpoint })) }
      if (method === 'query') {
        const mediaId = createHash('sha256').update(JSON.stringify([params.messageId, 'pic'])).digest('hex')
        return { items: [{ messageId: params.messageId, attachments: mediaStates.has(String(params.messageId)) ? [{ mediaId, state: mediaStates.get(String(params.messageId)) ? 'available' : 'not_downloaded' }] : [] }] }
      }
      if (method === 'media_observe') {
        const descriptor = params.descriptor as { message_id: string; source?: object }
        const available = descriptor.source !== undefined
        expect(params.reason).toBe(available ? 'pending' : 'not_downloaded')
        mediaStates.set(descriptor.message_id, available)
        return { mediaId: descriptor.message_id, available }
      }
      expect(method).toBe('ingest')
      saved.set(String(params.source), String(params.cursor))
      return { committed: true }
    },
  }, [])
  let capture = start()
  try {
    await expect.poll(() => ({ requested, states: [...mediaStates.values()], checkpoint: [...saved].some(([source]) => source.endsWith('-recent')) })).toEqual({ requested: true, states: [false], checkpoint: true })
    await capture.close()
    await writeFile(path, bytes)
    cached = true
    capture = start()
    await expect.poll(() => [...mediaStates.values()]).toEqual([true])
    await expect.poll(() => [...saved].filter(([source]) => source.startsWith('qq-local-history-') && !source.endsWith('-recent')).every(([, checkpoint]) => checkpoint === 'complete')).toBe(true)
    await capture.close()
    const completedDownloads = downloads
    capture = start()
    await expect.poll(() => capture.health().state).toBe('waiting')
    expect(downloads).toBe(completedDownloads)
    sequence = '2'
    await expect.poll(() => mediaStates.size).toBe(2)
    await expect.poll(() => [...saved].filter(([source]) => source.startsWith('qq-local-media-retry-')).map(([, checkpoint]) => checkpoint)).toEqual(['complete'])
    expect([...saved].filter(([source]) => source.startsWith('qq-local-media-retry-')).map(([, checkpoint]) => checkpoint)).toEqual(['complete'])
  } finally {
    await capture.close()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    await rm(home, { recursive: true })
  }
})

it.skipIf(process.platform === 'win32')('restores a crashed bridge once and waits for an explicit action after another crash', async () => {
  const { readFile, writeFile } = await import('node:fs/promises')
  const { createHash } = await import('node:crypto')
  const { managedProcesses } = await import('./processes.ts')
  const home = await mkdtemp(join(tmpdir(), 'qq-owned-recovery-'))
  const owner = await managedProcesses()
  const executable = join(home, 'qq-fixture.mjs')
  const entry = join(home, 'entry.cjs')
  const socket = join(home, 'bridge.sock')
  const pidFile = join(home, 'pids.json')
  const script = '#!/usr/bin/env node\n' +
    'import {createServer} from "node:net"; import {spawn} from "node:child_process"; import {writeFileSync} from "node:fs";\n' +
    'const helper=spawn(process.execPath,["-e","process.on(\\"SIGTERM\\",()=>{});setInterval(()=>{},1000)"],{stdio:"ignore"});\n' +
    `writeFileSync(${JSON.stringify(pidFile)},JSON.stringify({pid:process.pid,helper:helper.pid}));\n` +
    'createServer(c=>{c.on("error",()=>{});c.once("data",data=>{const r=JSON.parse(data.toString());' +
    'const result=r.method==="status"?{account:"123",events:0,epoch:String(process.pid)}:r.method==="contacts"?{info:{changedList:[]}}:r.method==="events"?[]:{};' +
    `c.end(JSON.stringify({result})+"\\n");});}).listen(${JSON.stringify(socket)});\n`
  await writeFile(executable, script, { mode: 0o700 })
  await writeFile(entry, 'fixture\n')
  const capture = new QQBridgeCapture({ enabled: true, account: '123', socket,
    intervalMs: 10, requestTimeoutMs: 1000, responseBytes: 65536, historyPages: 1,
    launch: { executable, sha256: createHash('sha256').update(script).digest('hex'), entry,
      entrySha256: createHash('sha256').update('fixture\n').digest('hex'), stateDirectory: home, stopTimeoutMs: 50 },
  }, { async control() { return { sources: [] } } }, [], owner.processes)
  const pids = async () => JSON.parse(await readFile(pidFile, 'utf8')) as { pid: number; helper: number }
  try {
    await expect.poll(() => capture.health().state).toBe('waiting')
    const first = await pids()
    process.kill(first.pid, 'SIGKILL')
    await expect.poll(async () => (await pids()).pid).not.toBe(first.pid)
    await expect.poll(() => capture.health().state).toBe('waiting')
    expect(() => process.kill(first.helper, 0)).toThrow()
    const second = await pids()
    process.kill(second.pid, 'SIGKILL')
    await expect.poll(() => capture.health().state).toBe('error')
    await expect.poll(() => {
      try { process.kill(second.helper, 0); return true } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'ESRCH') throw error
        return false
      }
    }).toBe(false)
    expect(await pids()).toEqual(second)
    await capture.login()
    await expect.poll(async () => (await pids()).pid).not.toBe(second.pid)
    await expect.poll(() => capture.health().state).toBe('waiting')
  } finally {
    await capture.close()
    await owner.close()
    await rm(home, { recursive: true })
  }
}, 15000)
