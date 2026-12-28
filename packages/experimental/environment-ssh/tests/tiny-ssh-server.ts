/**
 * A very small SSH server on 127.0.0.1 for tests that need a real OpenSSH client to sign in where no `sshd` can be
 * started. It speaks one algorithm of each kind and accepts whatever password it is told to. A command gets a
 * fixed answer, unless the test says what runs it.
 */
import {
  createCipheriv, createDecipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes,
  sign, verify, type KeyPairKeyObjectResult,
} from 'node:crypto'
import type { Readable, Writable } from 'node:stream'
import { createServer, type AddressInfo, type Socket } from 'node:net'

/** How the server signs a client in. */
export interface TinySshSignIn {
  /** Methods offered, in SSH's names. */
  readonly methods: readonly ('password' | 'keyboard-interactive' | 'publickey')[]
  /** The password or keyboard-interactive answer that is accepted. */
  readonly password?: string
  /** Question sent for keyboard-interactive. */
  readonly prompt?: string
  /** Runs a command of the client: its input, its output and its end. */
  readonly run?: (command: string) => TinySshProgram
}

/** A program behind one command. */
export interface TinySshProgram {
  readonly input: Writable
  readonly output: Readable
  readonly exited: Promise<number>
}

/** A running server and what clients sent it. */
export interface TinySshServer {
  readonly port: number
  /** Fingerprint of the host key, as OpenSSH prints it. */
  readonly fingerprint: string
  /** Every password or keyboard-interactive answer received. */
  readonly answers: string[]
  /** User names whose public-key signature was correct. */
  readonly signedIn: string[]
  close(): Promise<void>
}

const string = (value: string | Buffer): Buffer => {
  const bytes = typeof value === 'string' ? Buffer.from(value) : value
  return Buffer.concat([uint32(bytes.length), bytes])
}

function uint32(value: number): Buffer {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32BE(value)
  return bytes
}

const byte = (value: number): Buffer => Buffer.from([value])
const sha256 = (...parts: Buffer[]): Buffer => createHash('sha256').update(Buffer.concat(parts)).digest()

function mpint(bytes: Buffer): Buffer {
  let start = 0
  while (bytes[start] === 0) start += 1
  const trimmed = bytes.subarray(start)
  return string((trimmed[0]! & 0x80) === 0 ? trimmed : Buffer.concat([byte(0), trimmed]))
}

function reader(payload: Buffer) {
  let at = 1
  const bytes = (): Buffer => {
    const length = payload.readUInt32BE(at)
    const value = payload.subarray(at + 4, at + 4 + length)
    at += 4 + length
    return value
  }
  return {
    bytes,
    text: (): string => bytes().toString('utf8'),
    number: (): number => { at += 4; return payload.readUInt32BE(at - 4) },
    flag: (): boolean => payload[at++] !== 0,
  }
}

const rawKey = (key: ReturnType<typeof createPublicKey>): Buffer => Buffer.from(key.export({ format: 'jwk' }).x!, 'base64url')
const publicKeyOf = (curve: 'Ed25519' | 'X25519', raw: Buffer) =>
  createPublicKey({ key: { kty: 'OKP', crv: curve, x: raw.toString('base64url') }, format: 'jwk' })

/** One direction of an `aes128-gcm@openssh.com` stream. */
function gcm(key: Buffer, iv: Buffer) {
  const nonce = Buffer.from(iv)
  return { key, next: (): Buffer => {
    const current = Buffer.from(nonce)
    nonce.writeBigUInt64BE(BigInt.asUintN(64, nonce.readBigUInt64BE(4) + 1n), 4)
    return current
  } }
}

function serve(socket: Socket, signIn: TinySshSignIn, host: KeyPairKeyObjectResult,
  record: Pick<TinySshServer, 'answers' | 'signedIn'>): void {
  const hostBlob = Buffer.concat([string('ssh-ed25519'), string(rawKey(host.publicKey))])
  const version = 'SSH-2.0-orsus_test'
  let buffer = Buffer.alloc(0)
  let clientVersion: string | undefined
  let clientKexInit: Buffer | undefined
  let session: Buffer | undefined
  let incoming: ReturnType<typeof gcm> | undefined
  let outgoing: ReturnType<typeof gcm> | undefined
  let pendingIncoming: ReturnType<typeof gcm> | undefined
  let user = ''
  let channel = 0
  let program: TinySshProgram | undefined
  // What the client still accepts, and output waiting for it.
  let window = 0
  let waiting: Buffer = Buffer.alloc(0)
  let finished: number | undefined

  const send = (...parts: Buffer[]): void => {
    const payload = Buffer.concat(parts)
    const block = outgoing === undefined ? 8 : 16
    const counted = outgoing === undefined ? 5 : 1
    let padding = block - ((payload.length + counted) % block)
    if (padding < 4) padding += block
    const body = Buffer.concat([byte(padding), payload, randomBytes(padding)])
    const length = uint32(body.length)
    if (outgoing === undefined) {
      socket.write(Buffer.concat([length, body]))
      return
    }
    const cipher = createCipheriv('aes-128-gcm', outgoing.key, outgoing.next())
    cipher.setAAD(length)
    socket.write(Buffer.concat([length, cipher.update(body), cipher.final(), cipher.getAuthTag()]))
  }

  const kexInit = Buffer.concat([
    byte(20), randomBytes(16),
    ...['curve25519-sha256', 'ssh-ed25519', 'aes128-gcm@openssh.com', 'aes128-gcm@openssh.com',
      'hmac-sha2-256', 'hmac-sha2-256', 'none', 'none', '', ''].map(string),
    byte(0), uint32(0),
  ])

  const exchange = (clientPublic: Buffer): void => {
    const own = generateKeyPairSync('x25519')
    const serverPublic = rawKey(own.publicKey)
    const secret = mpint(diffieHellman({ privateKey: own.privateKey, publicKey: publicKeyOf('X25519', clientPublic) }))
    const hash = sha256(string(clientVersion!), string(version), string(clientKexInit!), string(kexInit),
      string(hostBlob), string(clientPublic), string(serverPublic), secret)
    session ??= hash
    send(byte(31), string(hostBlob), string(serverPublic),
      string(Buffer.concat([string('ssh-ed25519'), string(sign(null, hash, host.privateKey))])))
    send(byte(21))
    const derive = (letter: string, length: number): Buffer => sha256(secret, hash, Buffer.from(letter), session!).subarray(0, length)
    pendingIncoming = gcm(derive('C', 16), derive('A', 12))
    outgoing = gcm(derive('D', 16), derive('B', 12))
  }

  const flush = (): void => {
    while (waiting.length > 0 && window > 0) {
      const part = waiting.subarray(0, Math.min(16_384, window))
      waiting = waiting.subarray(part.length)
      window -= part.length
      send(byte(94), uint32(channel), string(part))
    }
    if (waiting.length > 0 || finished === undefined) return
    send(byte(98), uint32(channel), string('exit-status'), byte(0), uint32(finished))
    send(byte(96), uint32(channel))
    send(byte(97), uint32(channel))
    finished = undefined
  }

  const start = (command: string): void => {
    program = signIn.run!(command)
    program.output.on('data', (chunk: Buffer) => {
      waiting = Buffer.concat([waiting, chunk])
      flush()
    })
    program.input.on('error', () => {})
    const ended = new Promise<void>((resolve) => { program!.output.once('end', () => { resolve() }) })
    void Promise.all([program.exited, ended]).then(([code]) => {
      finished = code
      flush()
    })
  }

  // A program outlives its connection only until it reads the end of its input.
  socket.once('close', () => { program?.input.end() })

  const refuse = (): void => { send(byte(51), string(signIn.methods.join(',')), byte(0)) }
  const judge = (answer: string): void => {
    record.answers.push(answer)
    if (answer === signIn.password) send(byte(52))
    else refuse()
  }

  const authenticate = (payload: Buffer): void => {
    const request = reader(payload)
    user = request.text()
    const service = request.text()
    const method = request.text()
    if (!(signIn.methods as readonly string[]).includes(method)) { refuse(); return }
    if (method === 'password') {
      request.flag()
      judge(request.text())
      return
    }
    if (method === 'keyboard-interactive') {
      send(byte(60), string(''), string(''), string(''), uint32(1), string(signIn.prompt ?? 'Password: '), byte(0))
      return
    }
    const signed = request.flag()
    const algorithm = request.text()
    const blob = request.bytes()
    if (!signed) { send(byte(60), string(algorithm), string(blob)); return }
    const key = reader(Buffer.concat([byte(0), blob]))
    key.text()
    const publicKey = publicKeyOf('Ed25519', key.bytes())
    const signature = reader(Buffer.concat([byte(0), request.bytes()]))
    signature.text()
    const data = Buffer.concat([string(session!), byte(50), string(user), string(service), string('publickey'), byte(1),
      string(algorithm), string(blob)])
    if (!verify(null, data, publicKey, signature.bytes())) { refuse(); return }
    record.signedIn.push(user)
    send(byte(52))
  }

  const handle = (payload: Buffer): void => {
    const message = reader(payload)
    switch (payload[0]) {
      case 20: clientKexInit = Buffer.from(payload); break
      case 30: exchange(message.bytes()); break
      case 21: incoming = pendingIncoming; break
      case 5: send(byte(6), string(message.text())); break
      case 50: authenticate(payload); break
      case 61: {
        message.number()
        judge(message.text())
        break
      }
      case 80: {
        message.text()
        if (message.flag()) send(byte(82))
        break
      }
      case 90: {
        message.text()
        channel = message.number()
        window = message.number()
        send(byte(91), uint32(channel), uint32(0), uint32(2 ** 20), uint32(32_768))
        break
      }
      case 98: {
        message.number()
        const type = message.text()
        const reply = message.flag()
        if (reply) send(byte(99), uint32(channel))
        if (type !== 'exec') break
        if (signIn.run !== undefined) { start(message.text()); break }
        // What a health check reads. The command's input is taken and ignored.
        send(byte(94), uint32(channel), string('orsus-ok\nLinux x86_64\n'))
        send(byte(98), uint32(channel), string('exit-status'), byte(0), uint32(0))
        send(byte(96), uint32(channel))
        send(byte(97), uint32(channel))
        break
      }
      // Window adjust.
      case 93: {
        message.number()
        window += message.number()
        flush()
        break
      }
      // Data of the running program, given back to the client's window at once.
      case 94: {
        message.number()
        const data = message.bytes()
        if (program === undefined) break
        program.input.write(Buffer.from(data))
        send(byte(93), uint32(channel), uint32(data.length))
        break
      }
      // End of input.
      case 96: program?.input.end(); break
      // Disconnect.
      case 1: socket.end(); break
      // Everything else (input, window sizes, end of input) needs no answer.
      default: break
    }
  }

  const take = (): boolean => {
    if (clientVersion === undefined) {
      const end = buffer.indexOf('\n')
      if (end < 0) return false
      clientVersion = buffer.subarray(0, end).toString().replace(/\r$/u, '')
      buffer = buffer.subarray(end + 1)
      send(kexInit)
      return true
    }
    if (buffer.length < 4) return false
    const size = 4 + buffer.readUInt32BE(0) + (incoming === undefined ? 0 : 16)
    if (buffer.length < size) return false
    let body = buffer.subarray(4, size)
    if (incoming !== undefined) {
      const decipher = createDecipheriv('aes-128-gcm', incoming.key, incoming.next())
      decipher.setAAD(buffer.subarray(0, 4))
      decipher.setAuthTag(body.subarray(-16))
      body = Buffer.concat([decipher.update(body.subarray(0, -16)), decipher.final()])
    }
    buffer = buffer.subarray(size)
    handle(body.subarray(1, body.length - body[0]!))
    return true
  }

  socket.write(`${version}\r\n`)
  socket.on('error', () => { socket.destroy() })
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk])
    while (take()) { /* one message at a time */ }
  })
}

/**
 * Start a server on a free port of 127.0.0.1.
 * @param signIn - offered methods and the accepted answer.
 * @returns the running server.
 */
export async function startTinySshServer(signIn: TinySshSignIn): Promise<TinySshServer> {
  const host = generateKeyPairSync('ed25519')
  const answers: string[] = []
  const signedIn: string[] = []
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => { sockets.delete(socket) })
    serve(socket, signIn, host, { answers, signedIn })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const blob = Buffer.concat([string('ssh-ed25519'), string(rawKey(host.publicKey))])
  return {
    port: (server.address() as AddressInfo).port,
    fingerprint: `SHA256:${sha256(blob).toString('base64').replace(/=+$/u, '')}`,
    answers,
    signedIn,
    close: () => new Promise<void>((resolve) => {
      server.close(() => { resolve() })
      for (const socket of sockets) socket.destroy()
    }),
  }
}
