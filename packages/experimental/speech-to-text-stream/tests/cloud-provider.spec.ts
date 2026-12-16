/** Opt-in cloud realtime WebSocket provider: ctx.credentials lookup, fail-closed checks, and delta->final streaming. */
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import type { CredentialRef } from '@moonweaveai/orsus-credentials'
import type { SpeechStreamEvent } from '@moonweaveai/orsus-experimental-speech-to-text/types'
import { WebSocketServer } from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CloudRealtimeSpeechProvider } from '../src/cloud-provider.ts'
import { resolveConfig } from '../src/config.ts'

const servers: WebSocketServer[] = []
const contexts: Context[] = []
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => {
    for (const client of server.clients) client.terminate()
    server.close(() => { resolve() })
  })))
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

async function startRealtimeLoopback(): Promise<{
  readonly url: string
  readonly authHeaders: string[]
  readonly receivedMessages: Array<Record<string, unknown>>
  connectionCount: () => number
  sendServerError?: boolean
}> {
  const authHeaders: string[] = []
  const receivedMessages: Array<Record<string, unknown>> = []
  let connections = 0
  const state = {
    url: '',
    authHeaders,
    receivedMessages,
    connectionCount: () => connections,
    sendServerError: false,
  }
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  servers.push(wss)
  await new Promise<void>((resolve) => { wss.once('listening', () => { resolve() }) })
  const address = wss.address()
  if (address === null || typeof address === 'string') throw new Error('Expected TCP loopback address')
  state.url = `ws://127.0.0.1:${address.port}/v1/realtime?intent=transcription`

  wss.on('connection', (socket, req) => {
    connections++
    if (typeof req.headers.authorization === 'string') {
      authHeaders.push(req.headers.authorization)
    }
    let appendedCount = 0
    socket.on('message', (raw) => {
      const text = Buffer.isBuffer(raw)
        ? raw.toString('utf8')
        : Buffer.concat(Array.isArray(raw) ? raw : [Buffer.from(raw)]).toString('utf8')
      const msg = JSON.parse(text) as Record<string, unknown>
      receivedMessages.push(msg)
      if (msg.type === 'transcription_session.update') {
        socket.send(JSON.stringify({ type: 'transcription_session.updated' }))
        return
      }
      if (msg.type === 'input_audio_buffer.append') {
        appendedCount++
        if (state.sendServerError) {
          socket.send(JSON.stringify({ type: 'error', error: { message: 'quota rejected by loopback' } }))
          return
        }
        if (appendedCount === 1) {
          socket.send(JSON.stringify({ type: 'input_audio_buffer.speech_started', audio_start_ms: 40 }))
          socket.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', delta: 'hello ' }))
        } else if (appendedCount === 2) {
          socket.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.delta', delta: 'realtime' }))
        }
        return
      }
      if (msg.type === 'input_audio_buffer.commit') {
        socket.send(JSON.stringify({ type: 'input_audio_buffer.speech_stopped', audio_end_ms: 120 }))
        socket.send(JSON.stringify({
          type: 'conversation.item.input_audio_transcription.completed',
          transcript: 'hello realtime',
        }))
      }
    })
  })
  return state
}

function provideCredentials(ctx: Context, lookup: (ref: CredentialRef) => string | undefined): ReturnType<typeof vi.fn> {
  const resolve = vi.fn(async (ref: CredentialRef) => {
    const value = lookup(ref)
    return value === undefined ? undefined : { value, source: 'test-store' }
  })
  ctx.provide('credentials', { resolve } as never)
  return resolve
}

function encodeCanonicalWav16k(samples: Int16Array): Uint8Array {
  const dataBytes = samples.length * 2
  const buffer = Buffer.alloc(44 + dataBytes)
  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + dataBytes, 4)
  buffer.write('WAVEfmt ', 8, 'ascii')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(16000, 24)
  buffer.writeUInt32LE(32000, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < samples.length; i++) buffer.writeInt16LE(samples[i] ?? 0, 44 + i * 2)
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
}

describe('CloudRealtimeSpeechProvider', () => {
  it('makes zero outbound connections at construction and fails closed when ctx.credentials or secret is missing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-stt-cloud-closed-'))
    tempDirs.push(root)
    const server = await startRealtimeLoopback()
    const config = resolveConfig({ dataRoot: root, cloudRealtimeUrl: server.url, cloudCredentialName: 'OPENAI_API_KEY' })

    const ctxWithoutCreds = new Context()
    contexts.push(ctxWithoutCreds)
    const providerNoCreds = new CloudRealtimeSpeechProvider(ctxWithoutCreds, config)
    expect(server.connectionCount()).toBe(0)

    const stream1 = providerNoCreds.openStream({ language: 'en', sampleRate: 16000 }, new AbortController().signal)
    await expect(async () => {
      for await (const _event of stream1.results) { /* drain */ }
    }).rejects.toThrow('requires the credentials service')
    expect(server.connectionCount()).toBe(0)
    await providerNoCreds.dispose()

    const ctxMissingKey = new Context()
    contexts.push(ctxMissingKey)
    const resolveSpy = provideCredentials(ctxMissingKey, () => undefined)
    const providerMissingKey = new CloudRealtimeSpeechProvider(ctxMissingKey, config)
    const stream2 = providerMissingKey.openStream({ language: 'en', sampleRate: 24000 }, new AbortController().signal)
    await expect(async () => {
      for await (const _event of stream2.results) { /* drain */ }
    }).rejects.toThrow('Missing required credential OPENAI_API_KEY')
    expect(resolveSpy).toHaveBeenCalledWith('OPENAI_API_KEY')
    expect(server.connectionCount()).toBe(0)
    await providerMissingKey.dispose()
  })

  it('authenticates via ctx.credentials, streams resampled PCM-16 chunks, and emits speech-start/partial/speech-end/final', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-stt-cloud-stream-'))
    tempDirs.push(root)
    const server = await startRealtimeLoopback()
    const config = resolveConfig({
      dataRoot: root,
      cloudRealtimeUrl: server.url,
      cloudCredentialName: 'OPENAI_API_KEY',
      cloudModel: 'gpt-4o-mini-transcribe',
    })

    const ctx = new Context()
    contexts.push(ctx)
    let activeSecret = 'sk-test-token-v1'
    provideCredentials(ctx, ref => String(ref) === 'OPENAI_API_KEY' ? activeSecret : undefined)

    const provider = new CloudRealtimeSpeechProvider(ctx, config)
    expect(server.connectionCount()).toBe(0)

    const stream = provider.openStream({ language: 'en', sampleRate: 16000 }, new AbortController().signal)
    stream.push(new Int16Array(320).fill(500))
    stream.push(new Int16Array(320).fill(700))
    stream.finish()

    const events: SpeechStreamEvent[] = []
    for await (const event of stream.results) {
      events.push(event)
    }
    await stream[Symbol.asyncDispose]()

    expect(server.connectionCount()).toBe(1)
    expect(server.authHeaders).toEqual(['Bearer sk-test-token-v1'])
    expect(events).toEqual([
      { kind: 'speech-start' },
      { kind: 'partial', text: 'hello' },
      { kind: 'partial', text: 'hello realtime' },
      { kind: 'speech-end' },
      { kind: 'final', text: 'hello realtime', startMs: 40, endMs: 120 },
    ])
    expect(server.receivedMessages[0]).toMatchObject({
      type: 'transcription_session.update',
      session: {
        input_audio_format: 'pcm16',
        input_audio_transcription: { model: 'gpt-4o-mini-transcribe', language: 'en' },
      },
    })
    // Verify two 16 kHz 320-sample frames (40 ms total) resampled continuously to 24 kHz 960 samples (1920 bytes).
    const appendedBytes = server.receivedMessages
      .filter(msg => msg.type === 'input_audio_buffer.append')
      .reduce((sum, msg) => sum + Buffer.from(String(msg.audio), 'base64').byteLength, 0)
    expect(appendedBytes).toBe(1920)

    // Rotating the credential takes effect on the next operation without restarting the provider.
    activeSecret = 'sk-test-token-v2'
    const batchResult = await provider.transcribe(
      { audio: encodeCanonicalWav16k(new Int16Array(640).fill(400)), language: 'auto' },
      new AbortController().signal,
    )
    expect(batchResult.text).toBe('hello realtime')
    expect(server.authHeaders).toEqual(['Bearer sk-test-token-v1', 'Bearer sk-test-token-v2'])
    expect(await readdir(root)).toEqual([])
    await provider.dispose()
  })

  it('surfaces server error events and aborts cleanly on caller cancellation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-stt-cloud-err-'))
    tempDirs.push(root)
    const server = await startRealtimeLoopback()
    server.sendServerError = true
    const config = resolveConfig({ dataRoot: root, cloudRealtimeUrl: server.url })

    const ctx = new Context()
    contexts.push(ctx)
    provideCredentials(ctx, () => 'sk-test-err')
    const provider = new CloudRealtimeSpeechProvider(ctx, config)

    const stream = provider.openStream({ language: 'zh', sampleRate: 24000 }, new AbortController().signal)
    stream.push(new Int16Array(480).fill(100))
    await expect(async () => {
      for await (const _event of stream.results) { /* drain */ }
    }).rejects.toThrow('quota rejected by loopback')
    await stream[Symbol.asyncDispose]()

    server.sendServerError = false
    const abort = new AbortController()
    const stream2 = provider.openStream({ language: 'en', sampleRate: 48000 }, abort.signal)
    const nextRead = stream2.results[Symbol.asyncIterator]().next()
    abort.abort(new Error('stopped by user'))
    await expect(nextRead).rejects.toThrow('stopped by user')
    await stream2[Symbol.asyncDispose]()
    await provider.dispose()
  })
})
