/** Manifest verification, loopback HTTP downloads, `.part` resume, cancel, integrity rejection, and removal. */
import { deadline } from '@moonweaveai/orsus-timeout'
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SpeechPreparationState } from '@moonweaveai/orsus-experimental-speech-to-text/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveConfig } from '../src/config.ts'
import { LocalStreamingSpeechProvider } from '../src/local-provider.ts'
import {
  downloadArtifact,
  inspectModels,
  loadModelManifest,
  prepareModels,
  removeModels,
  SpeechStreamDownloadError,
  type ModelArtifact,
  type StreamingModelManifest,
} from '../src/manifest.ts'
import { createEnergyVadSession } from '../src/vad-stream.ts'

const tempDirs: string[] = []
const servers: Server[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => {
    server.close(() => { resolve() })
  })))
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function sha256(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

interface FixtureServerOptions {
  readonly files: Readonly<Record<string, Buffer>>
  readonly onRequest?: (req: IncomingMessage, res: ServerResponse, body: Buffer) => Promise<boolean> | boolean
}

async function startFixtureServer(options: FixtureServerOptions): Promise<{
  readonly origin: string
  readonly requests: Array<{ readonly method: string; readonly url: string; readonly range: string | undefined }>
}> {
  const requests: Array<{ readonly method: string; readonly url: string; readonly range: string | undefined }> = []
  const server = createServer((req, res) => {
    void (async () => {
      const url = req.url ?? '/'
      const method = req.method ?? 'GET'
      const range = typeof req.headers.range === 'string' ? req.headers.range : undefined
      requests.push({ method, url, range })
      const body = options.files[url]
      if (body === undefined) {
        res.writeHead(404)
        res.end('not found')
        return
      }
      if (options.onRequest !== undefined && await options.onRequest(req, res, body)) {
        return
      }
      if (method === 'HEAD') {
        res.writeHead(200, { 'content-length': String(body.length) })
        res.end()
        return
      }
      if (range !== undefined) {
        const match = /^bytes=(\d+)-$/.exec(range)
        if (match !== null) {
          const start = Number(match[1])
          if (start >= 0 && start < body.length) {
            const slice = body.subarray(start)
            res.writeHead(206, {
              'content-range': `bytes ${start}-${body.length - 1}/${body.length}`,
              'content-length': String(slice.length),
            })
            res.end(slice)
            return
          }
        }
      }
      res.writeHead(200, { 'content-length': String(body.length) })
      res.end(body)
    })()
  })
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => { resolve() }) })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Expected TCP loopback address')
  return { origin: `http://127.0.0.1:${address.port}`, requests }
}

function makeManifest(origin: string): {
  readonly manifest: StreamingModelManifest
  readonly files: Record<string, Buffer>
} {
  const encoderBuf = Buffer.from('A'.repeat(4096))
  const decoderBuf = Buffer.from('B'.repeat(2048))
  const joinerBuf = Buffer.from('C'.repeat(1024))
  const tokensBuf = Buffer.from('<blk> 0\nhello 1\nworld 2\n')
  const vadBuf = Buffer.from('V'.repeat(2048))

  const artifact = (path: string, name: string, buf: Buffer): ModelArtifact => ({
    name,
    url: `${origin}${path}`,
    bytes: buf.length,
    sha256: sha256(buf),
  })

  const files: Record<string, Buffer> = {
    '/models/encoder.int8.onnx': encoderBuf,
    '/models/decoder.int8.onnx': decoderBuf,
    '/models/joiner.int8.onnx': joinerBuf,
    '/models/tokens.txt': tokensBuf,
    '/vad/silero_vad.onnx': vadBuf,
  }
  const manifest: StreamingModelManifest = {
    version: 1,
    transducer: {
      id: 'sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20',
      precision: 'int8',
      encoder: artifact('/models/encoder.int8.onnx', 'encoder-epoch-99-avg-1.int8.onnx', encoderBuf),
      decoder: artifact('/models/decoder.int8.onnx', 'decoder-epoch-99-avg-1.int8.onnx', decoderBuf),
      joiner: artifact('/models/joiner.int8.onnx', 'joiner-epoch-99-avg-1.int8.onnx', joinerBuf),
      tokens: artifact('/models/tokens.txt', 'tokens.txt', tokensBuf),
    },
    vad: artifact('/vad/silero_vad.onnx', 'silero_vad.onnx', vadBuf),
  }
  return { manifest, files }
}

describe('streaming model manifest and downloads', () => {
  it('validates the bundled runtime/manifest.json pinned checksums', () => {
    const manifest = loadModelManifest()
    expect(manifest.version).toBe(1)
    expect(manifest.transducer.id).toBe('sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20')
    expect(manifest.transducer.encoder.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(manifest.transducer.decoder.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(manifest.transducer.joiner.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(manifest.transducer.tokens.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(manifest.vad.name).toBe('silero_vad.onnx')
    expect(manifest.vad.sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('keeps existing streaming caches usable and verifies both files of the optional final recognizer', async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), 'orsus-stt-final-'))
    tempDirs.push(dataRoot)
    const { files } = makeManifest('http://127.0.0.1:1')
    const server = await startFixtureServer({ files })
    const { manifest } = makeManifest(server.origin)
    const config = resolveConfig({ dataRoot, modelOrigins: [server.origin] })
    const signal = new AbortController().signal
    const previous = await prepareModels(config, signal, undefined, { manifest })
    const count = server.requests.length
    const updated = {
      ...manifest,
      finalRecognizer: { model: { ...manifest.transducer.encoder, name: 'model.int8.onnx' }, tokens: manifest.transducer.tokens },
    }
    expect(await inspectModels(config, signal, updated)).toEqual(previous)
    expect(server.requests).toHaveLength(count)
    const fileset = await prepareModels(config, signal, undefined, { manifest: updated })
    expect(server.requests).toHaveLength(count + 2)
    const final = fileset.finalRecognizer
    if (final === undefined) throw new Error('Missing verified final recognizer')
    expect(await inspectModels(config, signal, updated)).toEqual(fileset)
    await writeFile(final.model, 'damaged')
    expect(await inspectModels(config, signal, updated)).toBeUndefined()
    expect(await inspectModels({ ...config, refineFinals: false }, signal, updated)).toEqual(previous)
    await rm(final.model)
    expect(await inspectModels(config, signal, updated)).toBeUndefined()
    await removeModels(config, updated)
    expect(existsSync(final.tokens)).toBe(false)
  })

  it('upgrades just the output pair and keeps complete verified INT8 caches usable offline', async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), 'orsus-stt-precision-'))
    tempDirs.push(dataRoot)
    const { files } = makeManifest('http://127.0.0.1:1')
    const server = await startFixtureServer({ files })
    const { manifest } = makeManifest(server.origin)
    const config = resolveConfig({ dataRoot, modelOrigins: [server.origin] })
    const signal = new AbortController().signal
    const old = await prepareModels(config, signal, undefined, { manifest })
    const requests = server.requests.length
    const transducer = manifest.transducer
    const fp32Output = {
      decoder: { ...transducer.decoder, name: 'decoder.onnx' },
      joiner: { ...transducer.joiner, name: 'joiner.onnx' },
    }
    const upgraded = { ...manifest, transducer: { ...transducer, fp32Output } }
    expect(await inspectModels(config, signal, upgraded)).toEqual(old)
    expect(server.requests).toHaveLength(requests)
    const current = await prepareModels(config, signal, undefined, { manifest: upgraded })
    expect(server.requests).toHaveLength(requests + 2)
    expect(current.encoder).toBe(old.encoder)
    expect(current.decoder).toMatch(/decoder\.onnx$/)
    expect(current.joiner).toMatch(/joiner\.onnx$/)
    await writeFile(current.decoder, 'invalid')
    expect(await inspectModels(config, signal, upgraded)).toBeUndefined()
    await rm(current.decoder)
    expect(await inspectModels(config, signal, upgraded)).toBeUndefined()
    await removeModels(config, upgraded)
    for (const paths of [old, current]) {
      for (const file of [paths.encoder, paths.decoder, paths.joiner, paths.tokens, paths.vad]) {
        expect(existsSync(file)).toBe(false)
      }
    }
  })

  it('downloads models with progress, inspects disk caches without network, and removes all managed files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-stt-manifest-'))
    tempDirs.push(root)
    const placeholder = makeManifest('http://127.0.0.1:1')
    const server = await startFixtureServer({ files: placeholder.files })
    const { manifest } = makeManifest(server.origin)
    const config = resolveConfig({ dataRoot: join(root, 'speech'), modelOrigins: [server.origin], progressIntervalMs: 1 })

    // Disk-only inspection must not create dataRoot or hit the server.
    expect(await inspectModels(config, new AbortController().signal, manifest)).toBeUndefined()
    expect(existsSync(config.dataRoot)).toBe(false)
    expect(server.requests).toHaveLength(0)

    const states: SpeechPreparationState[] = []
    const paths = await prepareModels(config, new AbortController().signal, (state) => { states.push(state) }, { manifest })
    expect(existsSync(paths.encoder)).toBe(true)
    expect(existsSync(paths.vad)).toBe(true)
    expect(states.some(state => state.phase === 'downloading' && state.completedBytes === manifest.transducer.encoder.bytes)).toBe(true)

    const requestsAfterDownload = server.requests.length
    expect(await inspectModels(config, new AbortController().signal, manifest)).toEqual(paths)
    expect(server.requests.length).toBe(requestsAfterDownload)

    await removeModels(config, manifest)
    expect(existsSync(paths.encoder)).toBe(false)
    expect(existsSync(paths.vad)).toBe(false)
    expect(await inspectModels(config, new AbortController().signal, manifest)).toBeUndefined()
  })

  it('preserves `.part` on cancel and resumes via HTTP Range 206 on retry', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-stt-resume-'))
    tempDirs.push(root)
    const payload = Buffer.from('0123456789abcdef'.repeat(256))
    const half = Math.floor(payload.length / 2)
    let firstChunkSent!: () => void
    const halfSentPromise = new Promise<void>((resolve) => { firstChunkSent = resolve })
    let stalled = false

    const server = await startFixtureServer({
      files: { '/model.onnx': payload },
      onRequest: async (req, res, body) => {
        if (!stalled && req.method === 'GET' && req.headers.range === undefined) {
          stalled = true
          res.writeHead(200, { 'content-length': String(body.length) })
          res.write(body.subarray(0, half))
          firstChunkSent()
          await new Promise<void>((resolve) => { req.once('close', () => { resolve() }) })
          return true
        }
        return false
      },
    })

    const artifact: ModelArtifact = {
      name: 'model.onnx',
      url: `${server.origin}/model.onnx`,
      bytes: payload.length,
      sha256: sha256(payload),
    }

    const abort = new AbortController()
    const firstAttempt = downloadArtifact(artifact, root, abort.signal)
    await halfSentPromise
    // Allow stream chunk flush to reach disk before aborting.
    await vi.waitFor(async () => {
      const partStat = await stat(join(root, 'model.onnx.part'))
      expect(partStat.size).toBe(half)
    })
    abort.abort(new Error('paused by user'))
    await expect(firstAttempt).rejects.toThrow('paused by user')

    // `.part` remains on disk for resume.
    expect((await stat(join(root, 'model.onnx.part'))).size).toBe(half)

    const progressBytes: number[] = []
    const finalPath = await downloadArtifact(artifact, root, new AbortController().signal, (state) => {
      if (state.phase === 'downloading') progressBytes.push(state.completedBytes)
    })
    expect(finalPath).toBe(join(root, 'model.onnx'))
    expect(existsSync(join(root, 'model.onnx.part'))).toBe(false)
    expect(server.requests.some(req => req.range === `bytes=${half}-`)).toBe(true)
    expect(progressBytes[0]).toBe(half)
    expect(progressBytes[progressBytes.length - 1]).toBe(payload.length)
  })

  it('reports a refused connection and an expired deadline as their own download failures', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-stt-transport-'))
    tempDirs.push(root)
    const server = await startFixtureServer({ files: { '/slow.onnx': Buffer.from('data') }, onRequest: () => true })
    const artifact: ModelArtifact = { name: 'slow.onnx', url: `${server.origin}/slow.onnx`, bytes: 4, sha256: sha256(Buffer.from('data')) }
    using expiring = deadline(undefined, 50, 'SPEECH_STREAM_PREPARE_TIMEOUT')
    await expect(downloadArtifact(artifact, root, expiring.signal))
      .rejects.toMatchObject({ name: 'SpeechStreamDownloadError', download: { reason: 'timeout' } })

    await expect(downloadArtifact({ ...artifact, url: 'http://127.0.0.1:1/slow.onnx' }, root, new AbortController().signal))
      .rejects.toMatchObject({ name: 'SpeechStreamDownloadError', download: { reason: 'network' } })
  })

  it('rejects SHA-256 checksum mismatches and removes corrupted `.part` files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-stt-sha-'))
    tempDirs.push(root)
    const corrupted = Buffer.from('corrupted bytes!')
    const server = await startFixtureServer({ files: { '/bad.onnx': corrupted } })
    const artifact: ModelArtifact = {
      name: 'bad.onnx',
      url: `${server.origin}/bad.onnx`,
      bytes: corrupted.length,
      sha256: sha256(Buffer.from('expected  bytes!')),
    }

    await expect(downloadArtifact(artifact, root, new AbortController().signal))
      .rejects.toMatchObject({ name: 'SpeechStreamDownloadError', download: { reason: 'integrity', resource: 'bad.onnx' } })
    expect(existsSync(join(root, 'bad.onnx'))).toBe(false)
    expect(existsSync(join(root, 'bad.onnx.part'))).toBe(false)
  })

  it('falls back across configured origins, pins manual source without fallback, and drives LocalStreamingSpeechProvider lifecycle', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-stt-provider-prep-'))
    tempDirs.push(root)
    const placeholder = makeManifest('http://127.0.0.1:1')
    const failingServer = await startFixtureServer({
      files: placeholder.files,
      onRequest: (_req, res) => {
        res.writeHead(503)
        res.end('unavailable')
        return true
      },
    })
    const goodServer = await startFixtureServer({ files: placeholder.files })
    const { manifest } = makeManifest(goodServer.origin)
    const config = resolveConfig({
      dataRoot: root,
      modelOrigins: [failingServer.origin, goodServer.origin],
      progressIntervalMs: 1,
    })

    const backendFactory = vi.fn(() => ({
      createSession: () => ({
        vad: createEnergyVadSession(0.08),
        decoder: {
          acceptWaveform: () => {},
          inputFinished: () => {},
          decode: () => ({ text: 'ok', isEndpoint: false }),
          reset: () => {},
        },
      }),
    }))

    const provider = new LocalStreamingSpeechProvider(config, { manifest, backendFactory })
    provider.inspect()
    await vi.waitFor(() => { expect(provider.snapshot().phase).toBe('unprepared') })
    expect(backendFactory).not.toHaveBeenCalled()
    expect(() => provider.openStream({ language: 'auto', sampleRate: 16000 }, new AbortController().signal))
      .toThrow('Prepare the local streaming speech provider')

    // Manual pinned source failing must NOT fall back to goodServer.
    expect(() => { provider.prepare({ downloadSource: 'https://not-configured.example' }) }).toThrow('unavailable')
    provider.prepare({ downloadSource: failingServer.origin })
    await vi.waitFor(() => { expect(provider.snapshot().phase).toBe('failed') })
    expect(goodServer.requests).toHaveLength(0)
    const failedState = provider.snapshot()
    if (failedState.phase === 'failed') {
      expect(failedState.download?.reason).toBe('http')
      expect(failedState.download?.status).toBe(503)
    }

    // Default policy falls back from failingServer -> goodServer and loads backend.
    provider.prepare()
    await vi.waitFor(() => { expect(provider.snapshot().phase).toBe('ready') })
    expect(backendFactory).toHaveBeenCalledOnce()

    // Second provider instance inspecting intact disk cache enters standby without downloading or loading ONNX!
    const requestsBeforeInspect = goodServer.requests.length
    const secondFactory = vi.fn(() => backendFactory())
    const provider2 = new LocalStreamingSpeechProvider(config, { manifest, backendFactory: secondFactory })
    provider2.inspect()
    await vi.waitFor(() => { expect(provider2.snapshot().phase).toBe('standby') })
    expect(goodServer.requests.length).toBe(requestsBeforeInspect)
    expect(secondFactory).not.toHaveBeenCalled()

    // First stream wakes standby cache into ready without downloads.
    const wokenStream = provider2.openStream({ language: 'en', sampleRate: 16000 }, new AbortController().signal)
    expect(provider2.snapshot().phase).toBe('ready')
    expect(secondFactory).toHaveBeenCalledOnce()
    await wokenStream[Symbol.asyncDispose]()

    // Removal wipes caches and transitions back to unprepared.
    await provider2.removeModels()
    expect(provider2.snapshot().phase).toBe('unprepared')
    expect(await inspectModels(config, new AbortController().signal, manifest)).toBeUndefined()

    await provider.dispose()
    await provider2.dispose()
    expect(new SpeechStreamDownloadError({ resource: 'a', source: goodServer.origin, reason: 'network' }).name)
      .toBe('SpeechStreamDownloadError')
  })
})
