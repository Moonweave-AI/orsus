/** Exercises the installed QQ entry protocol without replacing a real QQ session. */
import { readFile, writeFile, mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { EventEmitter } from 'node:events'
import { createServer, connect, type Server, type Socket } from 'node:net'
import { expect, it } from 'vitest'

it.each(['managed', 'direct'] as const)('handles %s launch, snapshots media, scopes reads, and acknowledges retained events', async (mode) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'qq-entry-')))
  const source = fileURLToPath(new URL('../native/qq/entry.cjs', import.meta.url))
  const filename = join(home, 'entry.cjs')
  const helper = await readFile(source, 'utf8')
  expect(helper).not.toContain("require('./application.asar/app_launcher/index.js')")
  await writeFile(filename, helper + "require('./application.asar/app_launcher/index.js');\n")
  await writeFile(join(home, 'cantilune-bridge.json'), JSON.stringify({ stateDirectory: home, account: '123' }), { mode: 0o600 })
  const app = Object.assign(new EventEmitter(), { setPath: () => {} })
  let listener: Record<string, (messages: unknown) => void> | undefined
  let server: Server | undefined
  const timers = new Set<ReturnType<typeof setInterval>>()
  let nativeMessages: unknown[] = []
  let failLookup = false
  let lookupHook: (() => void) | undefined
  let downloadResult = 0
  let loginCalls = 0
  let videoUrls: { url: string }[] = []
  let visitUrls: { url: string }[] = []
  const visits: Record<string, unknown>[] = []
  const requests: string[] = []
  const video = Buffer.from('video bytes')

  const downloads: Record<string, unknown>[] = []
  const native = { init: () => {}, getRichMediaService: () => ({
    getVideoPlayUrlV2: () => ({ urlResult: { domainUrl: videoUrls } }),
    getVideoPlayUrlInVisit: (args: Record<string, unknown>) => { visits.push(args); return { urlResult: { domainUrl: visitUrls } } },
  }), getMsgService: () => ({ getMsgs: () => { lookupHook?.(); return { result: 0, msgList: nativeMessages } },
    getMsgsByMsgId: () => {
      if (failLookup) throw new Error('native lookup failed')
      lookupHook?.()
      return { msgList: nativeMessages }
    },
    downloadRichMedia: (args: Record<string, unknown>) => { downloads.push(args); return { result: downloadResult } },
    addKernelMsgListener: (value: Record<string, (messages: unknown) => void>) => { listener = value },
  }) }
  const processStub = { env: mode === 'managed' ? { CANTILUNE_QQ_PROBE: home, CANTILUNE_QQ_ACCOUNT: '123' } : {}, getuid: process.getuid,
    dlopen: (module: { exports: object }) => {
      module.exports = { NodeIKernelLoginService: { get: () => ({ quickLoginWithUin: () => { loginCalls++; return Promise.reject(new Error('fixture login rejected')) } }) }, NodeIQQNTWrapperSession: { getNTWrapperSession: () => native } }
    },
  }
  const originalLoadNative = processStub.dlopen
  let originalLauncherLoads = 0
  const require = createRequire(import.meta.url)
  const request = (method: string, params: object = {}) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const socket = connect(join(home, 'bridge.sock'))
    let data = ''
    socket.on('error', reject)
    socket.on('connect', () => { socket.write(JSON.stringify({ method, account: '123', ...params }) + '\n') })
    socket.on('data', (chunk: Buffer) => { data += chunk.toString() })
    socket.on('end', () => {
      try { resolve(JSON.parse(data) as Record<string, unknown>) }
      catch (error) { reject(error instanceof Error ? error : new Error('Invalid fixture reply', { cause: error })) }
    })
  })
  try {
    runInNewContext(await readFile(filename, 'utf8'), {
      __dirname: dirname(filename), Buffer, URL, AbortSignal, process: processStub,
      fetch: (url: URL) => { requests.push(url.hostname); return Promise.resolve(new Response(video)) },
      setInterval: (callback: () => void, ms: number) => { const timer = setInterval(callback, ms); timers.add(timer); return timer },
      clearInterval,
      require: (name: string): unknown => {
        if (name === './application.asar/app_launcher/index.js') {
          expect(processStub.dlopen).not.toBe(originalLoadNative)
          originalLauncherLoads++
          return {}
        }
        return name === 'electron' ? { app } : name === 'node:os' ? { homedir: () => home }
          : name === 'node:net' ? { createServer: (callback: (socket: Socket) => void) => { server = createServer(callback); return server } } : require(name)
      },
    })
    expect(originalLauncherLoads).toBe(1)
    await expect.poll(() => server?.listening).toBe(true)
    expect(await request('status')).toMatchObject({ result: { ready: false, events: 0 } })
    expect(await request('status', { account: 'other' })).toEqual({ error: 'request_failed' })
    const module = { exports: {} as { NodeIQQNTWrapperSession?: { getNTWrapperSession: () => typeof native } } }
    processStub.dlopen(module)
    // The installed interceptor identifies the native module by its absolute filename.
    Reflect.apply(processStub.dlopen, processStub, [module, join(dirname(filename), 'wrapper.node')])
    expect(await request('status')).toMatchObject({ result: { ready: false, loginReady: true } })
    expect(await request('login')).toMatchObject({ result: { requested: true } })
    expect(await readFile(join(home, 'startup.log'), 'utf8')).toContain('quick-login-failed')
    expect(await request('login')).toMatchObject({ result: { requested: true } })
    expect(loginCalls).toBe(1)
    const session = module.exports.NodeIQQNTWrapperSession!.getNTWrapperSession()
    Reflect.apply(session.init, session, [{ selfUin: '123' }])
    await expect.poll(() => listener !== undefined).toBe(true)
    expect(await request('status')).toMatchObject({ result: { ready: true, account: '123' } })
    const message = { chatType: 8, sendStatus: 2, peerUid: 'device', senderUin: '123', senderUid: 'self',
      msgSeq: '1', msgId: '1', msgTime: '1700000000', elements: [{ elementType: 1, textElement: { content: 'before' } }] }
    listener!.onRecvMsg!([message])
    message.elements[0]!.textElement.content = 'after'
    expect(await request('events', { after: 0 })).toMatchObject({ result: [{ message: { elements: [{ textElement: { content: 'before' } }] } }] })
    expect(await request('events', { after: 0, account: 'other' })).toEqual({ error: 'request_failed' })
    expect(() => { listener!.onRecvMsg!([{}]) }).not.toThrow()
    expect(await request('status')).toMatchObject({ result: { events: 1, faults: 1 } })
    await request('ack', { cursor: 1 })
    expect(await request('status')).toMatchObject({ result: { events: 0 } })
    const picture = { ...message, msgId: '2', msgSeq: '2', elements: [{ elementType: 2, elementId: 'image-1',
      picElement: { sourcePath: '/cache/image.jpg', fileName: 'image.jpg', fileSize: '42', md5HexStr: 'abc', picWidth: 8, picHeight: 9 } }] }
    listener!.onRecvMsg!([picture])
    picture.elements[0]!.picElement.sourcePath = '/changed.jpg'
    expect(await request('events', { after: 1 })).toMatchObject({ result: [{ message: { elements: [{ elementId: 'image-1',
      media: { kind: 'image', path: '/cache/image.jpg', name: 'image.jpg', size: '42', md5: 'abc', width: 8, height: 9 },
    }] } }] })

    nativeMessages = [picture]
    const params = { peer: { chatType: 8, peerUid: 'device' }, msgId: '2', elementId: 'image-1', maxBytes: 1024, timeoutMs: 10000 }
    expect(await request('downloadMedia', { ...params, account: 'other' })).toEqual({ error: 'request_failed' })
    expect(await request('downloadMedia', { ...params, maxBytes: 1 })).toMatchObject({ result: { state: 'size_limit' } })
    expect(downloads).toHaveLength(0)
    downloadResult = 1
    expect(await request('downloadMedia', params)).toMatchObject({ result: { state: 'unavailable' } })
    downloadResult = 0
    expect(await request('downloadMedia', params)).toMatchObject({ result: { state: 'pending' } })
    expect(await request('downloadMedia', params)).toMatchObject({ result: { state: 'pending' } })
    expect(downloads).toHaveLength(2)
    expect(downloads[1]).toMatchObject({ msgId: '2', elementId: 'image-1', filePath: '', downloadType: 1 })
    const existing = join(home, 'client-image.jpg')
    await writeFile(existing, Buffer.alloc(42))
    listener!.onRichMediaDownloadComplete!({ msgId: 'unrelated', msgElementId: 'image-1', filePath: existing })
    expect(await request('events', { after: 2 })).toMatchObject({ result: [] })
    failLookup = true
    expect(() => { listener!.onRichMediaDownloadComplete!({ msgId: '2', msgElementId: 'image-1', filePath: existing }) }).not.toThrow()
    await expect.poll(() => readFile(join(home, 'startup.log'), 'utf8')).toContain('media-refresh-failed')
    expect((await request('status')).result).toMatchObject({ faults: 1 })
    failLookup = false
    expect(await request('downloadMedia', params)).toMatchObject({ result: { state: 'available', path: existing } })
    await rm(existing)
    expect(await request('downloadMedia', params)).toMatchObject({ result: { state: 'pending' } })
    listener!.onRichMediaDownloadComplete!({ msgId: '2', msgElementId: 'image-1', filePath: existing })
    expect(await request('downloadMedia', params)).toMatchObject({ result: { state: 'pending' } })
    await writeFile(existing, Buffer.alloc(10))
    expect(await request('events', { after: 2 })).toMatchObject({ result: [] })
    expect(await request('downloadMedia', params)).toMatchObject({ result: { state: 'pending' } })
    expect(downloads).toHaveLength(3)
    await writeFile(existing, Buffer.alloc(42))
    expect(await request('downloadMedia', params)).toMatchObject({ result: { state: 'available', path: existing } })
    await expect.poll(async () => (await request('events', { after: 2 })).result).toMatchObject([{ message: { elements: [{ media: { path: existing } }] } }])
    picture.elements[0]!.picElement.sourcePath = existing
    expect(await request('downloadMedia', params)).toMatchObject({ result: { state: 'available', path: existing } })
    expect(downloads).toHaveLength(3)
    expect(await request('status')).toMatchObject({
      result: { mediaDownloads: { submitted: 3, rejected: 1, callbackWithPath: 2, callbackWithoutPath: 0, pending: 0 } },
    })

    const { result: priorStatus } = await request('status')
    if (priorStatus === null || typeof priorStatus !== 'object' || !('epoch' in priorStatus) || typeof priorStatus.epoch !== 'string') throw new Error('Missing bridge epoch')
    const oldEpoch = priorStatus.epoch
    picture.elements[0]!.picElement.sourcePath = ''
    lookupHook = () => {
      Reflect.apply(session.init, session, [{ selfUin: '456' }])
      Reflect.apply(session.init, session, [{ selfUin: '123' }])
    }
    expect(await request('downloadMedia', params)).toMatchObject({ result: { state: 'unavailable' } })
    expect(await request('history', { peer: params.peer, before: '0' })).toEqual({ error: 'request_failed' })
    expect(downloads).toHaveLength(3)
    lookupHook = undefined
    listener!.onRecvMsg!([message])
    expect(await request('events', { after: 0, epoch: oldEpoch })).toEqual({ error: 'request_failed' })
    expect(await request('ack', { cursor: 1, epoch: oldEpoch })).toEqual({ error: 'request_failed' })
    expect(await request('events', { after: 0 })).toMatchObject({ result: [{ id: 1 }] })
    expect(await request('downloadMedia', params)).toMatchObject({ result: { state: 'pending' } })
    expect(downloads).toHaveLength(4)
    listener!.onRichMediaDownloadComplete!({ msgId: '2', msgElementId: 'image-1' })
    expect(await request('status')).toMatchObject({
      result: { mediaDownloads: { submitted: 4, callbackWithoutPath: 1, pending: 0 } },
    })
    expect(await request('downloadMedia', params)).toMatchObject({ result: { state: 'unavailable' } })
    expect(downloads).toHaveLength(4)
    expect(downloads.every(item => item.triggerType === 0)).toBe(true)

    nativeMessages = [{ ...picture, elements: [{ elementType: 5, elementId: 'video-1',
      videoElement: { sourcePath: '/cache/preview', filePath: existing, fileSize: '42', videoMd5: 'abc' },
    }] }]
    expect(await request('history', { peer: params.peer, before: '0' })).toMatchObject({
      result: { msgList: [{ elements: [{ media: { kind: 'video', path: existing } }] }] },
    })
    expect(await request('downloadMedia', { ...params, elementId: 'video-1' })).toMatchObject({ result: { state: 'available', path: existing } })
    expect(downloads).toHaveLength(4)

    const cache = join(home, 'Library/Application Support/QQ/nt_qq_123abc/nt_data/Video/2026-11/Ori')
    await mkdir(cache, { recursive: true })
    const destination = join(cache, 'new-video.mp4')
    nativeMessages = [{ ...picture, elements: [{ elementType: 5, elementId: 'cold-video', videoElement: {
      filePath: destination, fileSize: String(video.length), videoMd5: createHash('md5').update(video).digest('hex'),
    } }] }]
    videoUrls = [{ url: 'https://qq.com.invalid/video' }, { url: 'http://multimedia.nt.qq.com/video' }]
    expect(await request('downloadMedia', { ...params, elementId: 'cold-video' })).toMatchObject({ result: { state: 'available', path: destination } })
    expect(requests).toEqual(['multimedia.nt.qq.com'])
    expect(await readFile(destination)).toEqual(video)
    expect(downloads).toHaveLength(4)

    await rm(destination)
    videoUrls = []
    visitUrls = [{ url: 'https://multimedia.nt.qq.com/video' }]
    expect(await request('downloadMedia', { ...params, elementId: 'cold-video' })).toMatchObject({ result: { state: 'available', path: destination } })
    expect(visits.at(-1)).toMatchObject({ msgId: picture.msgId, peerUid: picture.peerUid, useHttps: true,
      elem: { elementId: 'cold-video', elementType: 5 } })
    expect(await readFile(destination)).toEqual(video)

  } finally {
    for (const timer of timers) clearInterval(timer)
    if (server !== undefined) await new Promise<void>((resolve, reject) => {
      server!.close((error) => { if (error) reject(error); else resolve() })
    })
    await rm(home, { recursive: true })
  }
})
