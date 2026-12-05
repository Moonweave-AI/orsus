/** Fixtures for the `look` specs: generated images and a scripted DevTools server standing in for the Agent's browser endpoint. */

import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import sharp from 'sharp'
import { WebSocketServer } from 'ws'
import type { WebSocket } from 'ws'

/** A PNG of one colour. */
export function solid(width: number, height: number, color = '#3366cc'): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer()
}

/** A PNG with a red left half and a blue right half, so a crop shows which side it kept. */
export async function halves(width: number, height: number): Promise<Buffer> {
  const left = await sharp({ create: { width: width / 2, height, channels: 3, background: '#ff0000' } }).png().toBuffer()
  return sharp({ create: { width, height, channels: 3, background: '#0000ff' } }).composite([{ input: left, left: 0, top: 0 }]).png().toBuffer()
}

/** An incompressible PNG, so a byte bound forces scaling. */
export function noise(width: number, height: number): Promise<Buffer> {
  return sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer()
}

/** Colour of the pixel at the centre of the left or right quarter of a PNG. */
export async function sample(png: Uint8Array, side: 'left' | 'right'): Promise<string> {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true })
  const x = side === 'left' ? Math.floor(info.width / 4) : Math.floor((info.width * 3) / 4)
  const offset = (Math.floor(info.height / 2) * info.width + x) * info.channels
  return [...data.subarray(offset, offset + 3)].map(value => value.toString(16).padStart(2, '0')).join('')
}

/** How the scripted browser answers a command. */
export interface BrowserScript {
  /** PNG the screenshot command returns. */
  readonly screenshot: Uint8Array
  /** Error text `Page.navigate` reports, when the page cannot load. */
  readonly navigateError?: string
  /** Never fire the load event. */
  readonly noLoad?: boolean
  /** Never answer `Target.closeTarget`. */
  readonly ignoreClose?: boolean
  /** Answer `Target.createTarget` with no target id. */
  readonly noTarget?: boolean
  /** Send a frame that is not JSON after the page is created. */
  readonly garbage?: boolean
  /** Close the connection when the screenshot is requested. */
  readonly dropOnScreenshot?: boolean
  /** Message of the error `Emulation.setDeviceMetricsOverride` answers with. */
  readonly metricsError?: string
  /** Answer `Page.enable` with an error that has no message. */
  readonly silentError?: boolean
  /** Reply to `/json/version` without a debugging address. */
  readonly noAddress?: boolean
}

/** A listening DevTools stand-in and what it saw. */
export interface FakeBrowser {
  /** HTTP debugging URL. */
  readonly endpoint: string
  /** Commands received, in order, with their params. */
  readonly commands: { method: string; params: unknown; sessionId?: string }[]
  /** Open connections. */
  readonly sockets: Set<WebSocket>
  /** Stop listening and drop every connection. */
  close(): Promise<void>
}

/**
 * Start a scripted browser endpoint on loopback.
 * @param script - how it answers.
 * @returns the endpoint and its command log.
 */
export async function fakeBrowser(script: BrowserScript): Promise<FakeBrowser> {
  const commands: FakeBrowser['commands'] = []
  const sockets = new Set<WebSocket>()
  const server: Server = createServer((request, response) => {
    if (request.url !== '/json/version') {
      response.writeHead(404).end()
      return
    }
    const { port } = server.address() as AddressInfo
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(script.noAddress === true ? {} : { webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/token` }))
  })
  const sockets_ = new WebSocketServer({ server })
  sockets_.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => { sockets.delete(socket) })
    socket.on('message', (data) => {
      const message = JSON.parse(Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(new Uint8Array(data)).toString('utf8')) as { id: number; method: string; params: unknown; sessionId?: string }
      commands.push({
        method: message.method,
        params: message.params,
        ...message.sessionId === undefined ? {} : { sessionId: message.sessionId },
      })
      const reply = (result: object): void => { socket.send(JSON.stringify({ id: message.id, result })) }
      switch (message.method) {
        case 'Target.createTarget': {
          if (script.noTarget === true) reply({})
          else reply({ targetId: 'page-1' })
          if (script.garbage === true) socket.send('not json')
          return
        }
        case 'Target.attachToTarget': reply({ sessionId: 'session-1' }); return
        case 'Page.navigate':
          if (script.navigateError !== undefined) {
            reply({ errorText: script.navigateError })
            return
          }
          reply({ frameId: 'frame' })
          if (script.noLoad !== true) socket.send(JSON.stringify({ method: 'Page.loadEventFired', params: {}, sessionId: 'session-1' }))
          return
        case 'Page.captureScreenshot':
          if (script.dropOnScreenshot === true) socket.close()
          else reply({ data: Buffer.from(script.screenshot).toString('base64') })
          return
        case 'Target.closeTarget':
          if (script.ignoreClose !== true) reply({ success: true })
          return
        case 'Emulation.setDeviceMetricsOverride':
          if (script.metricsError === undefined) reply({})
          else socket.send(JSON.stringify({ id: message.id, error: { message: script.metricsError } }))
          return
        case 'Page.enable':
          if (script.silentError === true) socket.send(JSON.stringify({ id: message.id, error: {} }))
          else {
            // A message with neither id nor method, then a bare reply without a result: both are ignored or defaulted.
            socket.send('{}')
            socket.send(JSON.stringify({ id: message.id }))
          }
          return
        default: reply({})
      }
    })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const { port } = server.address() as AddressInfo
  return {
    endpoint: `http://127.0.0.1:${port}`,
    commands,
    sockets,
    async close() {
      for (const socket of sockets) socket.terminate()
      sockets_.close()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() })
    },
  }
}
