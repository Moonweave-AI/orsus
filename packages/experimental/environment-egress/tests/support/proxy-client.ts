/** Raw-socket clients for the forward proxy: byte-exact requests, tunnels, and waiting for the proxy to close. */

import { connect as netConnect, type Socket } from 'node:net'

/** Write `payload`, then collect everything the proxy sends until it closes the connection. */
export async function rawExchange(port: number, payload: string | Buffer, host = '127.0.0.1'): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const socket = netConnect({ host, port }, () => { socket.write(payload) })
    const chunks: Buffer[] = []
    socket.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    socket.once('close', () => { resolve(Buffer.concat(chunks).toString('latin1')) })
    socket.once('error', reject)
  })
}

/** Open a connection that stays open; resolves once the socket is connected. */
export async function openSocket(port: number, host = '127.0.0.1'): Promise<Socket> {
  return await new Promise<Socket>((resolve, reject) => {
    const socket = netConnect({ host, port }, () => { resolve(socket) })
    socket.once('error', reject)
  })
}

/** Resolves when `socket` closes (immediately if it already has). */
export async function closed(socket: Socket): Promise<void> {
  if (socket.destroyed) return
  await new Promise<void>((resolve) => { socket.once('close', () => { resolve() }) })
}

/** Resolve with the next `data` chunk on `socket` as text. */
export async function nextChunk(socket: Socket): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    socket.once('data', (chunk: Buffer) => { resolve(chunk.toString('latin1')) })
    socket.once('error', reject)
  })
}

/** Status codes of every HTTP response found in `text`, in order. */
export function statusCodes(text: string): number[] {
  return [...text.matchAll(/HTTP\/1\.1 (\d{3})/g)].map(match => Number(match[1]))
}

/** Write `payload` and collect the reply until the proxy has been quiet for `idleMs`, then close; for kept-alive replies. */
export async function rawExchangeIdle(port: number, payload: string | Buffer, idleMs = 200): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const socket = netConnect({ host: '127.0.0.1', port }, () => { socket.write(payload) })
    const chunks: Buffer[] = []
    let timer: NodeJS.Timeout | undefined
    const finish = (): void => {
      clearTimeout(timer)
      socket.destroy()
      resolve(Buffer.concat(chunks).toString('latin1'))
    }
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
      clearTimeout(timer)
      timer = setTimeout(finish, idleMs)
    })
    socket.once('close', finish)
    socket.once('error', reject)
  })
}
