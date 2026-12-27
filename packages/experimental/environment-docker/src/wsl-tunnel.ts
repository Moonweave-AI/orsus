/**
 * A loopback port inside a WSL distribution carried to a Windows loopback port over the standard input and output of
 * one `wsl.exe` process. No network path between WSL and Windows is used, so Windows Defender Firewall, VPNs and the
 * WSL networking mode do not apply, and no administrator rights are needed.
 * @module @moonweaveai/orsus-experimental-environment-docker/wsl-tunnel
 */
import { connect, type Socket } from 'node:net'
import { decoder } from './process-output.ts'
import type { WslChild } from './wsl-engine.ts'

/** Frames: type (1 byte), connection (4 bytes), length (4 bytes), payload. */
const OPEN = 1
const DATA = 2
const CLOSE = 3
const HEADER = 9
const READY = /ORSUS-TUNNEL (\d+)\n/u

const ERROR_CHARS = 4000

/** The last lines of an error output, on one line and without the sign-in part of any address in it. */
function lastLines(text: string): string {
  return text.replaceAll('\0', '').split(/\r?\n/u)
    .map(line => line.trim()).filter(line => line !== '' && !line.startsWith('wsl:'))
    .slice(-3).join(' ').replace(/\/\/[^\s/@]+@/gu, '//').slice(-500)
}

/** The listener inside the distribution; it needs only the `python3` of the Ubuntu image. */
const LISTENER = `
import os, socket, struct, sys, threading
server = socket.socket()
server.bind(('127.0.0.1', 0))
server.listen(64)
lock = threading.Lock()
peers = {}
def send(kind, ident, data=b''):
    with lock:
        sys.stdout.buffer.write(struct.pack('>BII', kind, ident, len(data)) + data)
        sys.stdout.buffer.flush()
def pump(ident, peer):
    try:
        while True:
            data = peer.recv(65536)
            if not data: break
            send(2, ident, data)
    except OSError:
        pass
    send(3, ident)
def accept():
    ident = 0
    while True:
        peer = server.accept()[0]
        ident += 1
        peers[ident] = peer
        send(1, ident)
        threading.Thread(target=pump, args=(ident, peer), daemon=True).start()
sys.stdout.buffer.write(b'ORSUS-TUNNEL %d\\n' % server.getsockname()[1])
sys.stdout.buffer.flush()
threading.Thread(target=accept, daemon=True).start()
while True:
    head = sys.stdin.buffer.read(9)
    if len(head) < 9: break
    kind, ident, size = struct.unpack('>BII', head)
    data = sys.stdin.buffer.read(size)
    peer = peers.get(ident)
    if peer is None: continue
    try:
        if kind == 2: peer.sendall(data)
        else: peer.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass
os._exit(0)
`

/**
 * The command that runs the listener. It is one argument without spaces to split or `$` to expand on its way through
 * `wsl.exe`.
 */
export const TUNNEL_COMMAND: readonly string[] = [
  'python3', '-c', `import base64;exec(base64.b64decode('${Buffer.from(LISTENER).toString('base64')}'))`,
]

/** A tunnel that is listening inside the distribution. */
export interface WslTunnel {
  /** Loopback port inside the distribution. */
  readonly port: number
  /** @returns the last lines the listener or `wsl.exe` wrote as errors, without sign-in data. */
  said(): string
  /** End the listener and every connection. */
  close(): void
}

/**
 * Connect each client of the listener to a Windows loopback port.
 * @param child - started process running {@link TUNNEL_COMMAND} inside the distribution.
 * @param port - Windows loopback port.
 * @param signal - cancels the wait for the listener.
 * @returns the tunnel once the listener reported its port.
 * @throws Error naming what the process printed, errors included, when it ended before listening.
 */
export async function openWslTunnel(child: WslChild, port: number, signal: AbortSignal): Promise<WslTunnel> {
  const sockets = new Map<number, Socket>()
  const close = (): void => {
    for (const socket of sockets.values()) socket.destroy()
    child.kill()
  }
  const frame = (kind: number, id: number, data: Buffer = Buffer.alloc(0)): boolean => {
    const head = Buffer.alloc(HEADER)
    head.writeUInt8(kind, 0)
    head.writeUInt32BE(id, 1)
    head.writeUInt32BE(data.length, 5)
    return child.stdin.write(Buffer.concat([head, data]))
  }
  const open = (id: number): void => {
    const socket = connect(port, '127.0.0.1')
    sockets.set(id, socket)
    socket.on('data', (data: Buffer) => {
      if (frame(DATA, id, data)) return
      socket.pause()
      child.stdin.once('drain', () => { socket.resume() })
    })
    socket.on('error', () => { socket.destroy() })
    socket.on('close', () => { if (sockets.delete(id) && child.stdin.writable) frame(CLOSE, id) })
  }
  let pending: Buffer = Buffer.alloc(0)
  let errors = ''
  const decode = decoder()
  child.stderr?.on('data', (chunk: Buffer) => { errors = (errors + decode(chunk)).slice(-ERROR_CHARS) })
  const said = (): string => lastLines(errors)
  const listening = await new Promise<number>((resolve, reject) => {
    let ready = false
    const fail = (why: string): void => {
      close()
      const printed = pending.toString('utf8').replaceAll('\0', '').trim().slice(-500)
      reject(new Error([why, printed, said()].filter(Boolean).join(' ')))
    }
    const abort = (): void => { fail('The tunnel was cancelled.') }
    signal.addEventListener('abort', abort, { once: true })
    child.stdin.on('error', () => {})
    child.on('error', (error) => { fail(error.message) })
    child.on('close', (code) => {
      signal.removeEventListener('abort', abort)
      if (!ready) fail(`The tunnel process ended with code ${String(code)}.`)
      else close()
    })
    // A signal that is already aborted never reports it again.
    if (signal.aborted) abort()
    child.stdout.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk])
      if (!ready) {
        const match = READY.exec(pending.toString('latin1'))
        if (match === null) return
        ready = true
        pending = pending.subarray(match.index + match[0].length)
        resolve(Number(match[1]))
      }
      while (pending.length >= HEADER) {
        const length = pending.readUInt32BE(5)
        if (pending.length < HEADER + length) return
        const kind = pending.readUInt8(0)
        const id = pending.readUInt32BE(1)
        const data = pending.subarray(HEADER, HEADER + length)
        pending = pending.subarray(HEADER + length)
        if (kind === OPEN) open(id)
        else if (kind === DATA) sockets.get(id)?.write(data)
        else if (kind === CLOSE) sockets.get(id)?.end()
      }
    })
  })
  return { port: listening, said, close }
}
