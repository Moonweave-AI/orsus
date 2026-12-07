/**
 * A small HTTP server that speaks the ComfyUI endpoints the provider uses, and a subprocess runtime whose relay
 * processes connect to it: the whole relay path runs without ComfyUI, a GPU, or a container.
 * @module
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { PassThrough } from 'node:stream'
import type { SubprocessHandle, SubprocessRuntime, SubprocessSpawnSpec } from '@moonweaveai/cantilune-subprocess'
import { recorded } from './replay.ts'

const PROMPT_ID = '5a1d7a4e-9c0b-4b1f-8f43-0c2f1e6a7b11'

/** Behaviour of the fake server. */
export interface FakeOptions {
  /** Status checks that answer "not finished" before the job completes. */
  pendingChecks: number
  /** Number of images the output node lists. */
  images: number
}

/** A fake ComfyUI server and what it received. */
export class FakeComfyui {
  readonly requests: { method: string; url: string; body: string }[] = []
  private readonly server: Server
  private checks = 0
  private interrupted = false
  private png = Buffer.alloc(0)

  /** @param options - status-check delay and image count. */
  constructor(readonly options: FakeOptions = { pendingChecks: 1, images: 1 }) {
    const view = recorded('image-to-image.json').find(exchange => exchange.request.path.startsWith('/view'))
    this.png = Buffer.from(view?.response.base64 ?? '', 'base64')
    this.server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => { this.handle(request, response, Buffer.concat(chunks).toString('latin1')) })
    })
  }

  /**
   * Start listening on a free loopback port.
   * @returns the port.
   */
  async listen(): Promise<number> {
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve))
    return (this.server.address() as AddressInfo).port
  }

  /** Stop the server and drop its connections. */
  async close(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise<void>(resolve => this.server.close(() => { resolve() }))
  }

  private handle(request: IncomingMessage, response: ServerResponse, body: string): void {
    const url = request.url ?? ''
    this.requests.push({ method: request.method ?? '', url, body })
    const json = (value: unknown): void => { response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value)) }
    if (request.method === 'POST' && url === '/upload/image') {
      const name = /filename="([^"]+)"/u.exec(body)?.[1] ?? 'unknown.png'
      json({ name, subfolder: '', type: 'input' })
    } else if (request.method === 'POST' && url === '/prompt') {
      json({ prompt_id: PROMPT_ID, number: 1, node_errors: {} })
    } else if (url === `/history/${PROMPT_ID}`) {
      this.checks += 1
      const files = Array.from({ length: this.options.images }, (_unused, index) => ({ filename: `out_${index + 1}.png`, subfolder: '', type: 'output' }))
      json(this.checks <= this.options.pendingChecks ? {} : { [PROMPT_ID]: { outputs: { 9: { images: files } }, status: { status_str: 'success', completed: true, messages: [] } } })
    } else if (url.startsWith('/view?')) {
      response.writeHead(200, { 'content-type': 'image/png' }).end(this.png)
    } else if (request.method === 'GET' && url === '/queue') {
      json({ queue_running: this.interrupted ? [] : [[1, PROMPT_ID]], queue_pending: [] })
    } else if (url === '/interrupt') {
      this.interrupted = true
      json({})
    } else {
      response.writeHead(404).end('not found')
    }
  }
}

/** A runtime that records spawn specs. */
export interface RelayRuntime {
  readonly runtime: SubprocessRuntime
  readonly specs: SubprocessSpawnSpec[]
}

/**
 * Build a subprocess runtime whose processes copy their stdio to `127.0.0.1:<last argument>`, as the relay source does.
 * @returns the runtime and the specs it was asked to run.
 */
export function relayRuntime(): RelayRuntime {
  const specs: SubprocessSpawnSpec[] = []
  const spawn = (spec: SubprocessSpawnSpec): SubprocessHandle => {
    specs.push(spec)
    const socket = connect({ host: '127.0.0.1', port: Number(spec.argv.at(-1)) })
    const done = new Promise<{ exitCode: number; signal: null }>((resolve) => { socket.once('close', () => { resolve({ exitCode: 0, signal: null }) }) })
    socket.on('error', () => {})
    return {
      stdin: socket, stdout: socket, stderr: new PassThrough(), control: undefined, collected: {}, done,
      terminate: () => { socket.destroy() },
      waitForExit: () => done.then(() => true),
    }
  }
  const runtime: Partial<SubprocessRuntime> = { spawn }
  return { runtime: runtime as SubprocessRuntime, specs }
}
