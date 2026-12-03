/** Hand-built TLS ClientHello records for parser and proxy tests. */

/** TLS extension TLV. */
export function extension(type: number, data: Buffer): Buffer {
  const out = Buffer.alloc(4 + data.length)
  out.writeUInt16BE(type, 0)
  out.writeUInt16BE(data.length, 2)
  data.copy(out, 4)
  return out
}

/** `server_name` extension payload holding the given `[nameType, name]` entries. */
export function serverNameList(entries: ReadonlyArray<readonly [number, string]>): Buffer {
  const items = entries.map(([type, name]) => {
    const raw = Buffer.from(name, 'latin1')
    const out = Buffer.alloc(3 + raw.length)
    out.writeUInt8(type, 0)
    out.writeUInt16BE(raw.length, 1)
    raw.copy(out, 3)
    return out
  })
  const body = Buffer.concat(items)
  const out = Buffer.alloc(2 + body.length)
  out.writeUInt16BE(body.length, 0)
  body.copy(out, 2)
  return out
}

/** Whole `server_name` extension for one host name. */
export function sniExtension(name: string): Buffer {
  return extension(0x0000, serverNameList([[0, name]]))
}

/** Handshake body (version, random, session id, ciphers, compression, optional extension block). */
export function helloBody(options: {
  readonly sessionId?: Buffer
  readonly ciphers?: Buffer
  readonly compression?: Buffer
  readonly extensions?: Buffer | undefined
  readonly extensionsLength?: number
} = {}): Buffer {
  const sessionId = options.sessionId ?? Buffer.alloc(0)
  const ciphers = options.ciphers ?? Buffer.from([0x13, 0x01])
  const compression = options.compression ?? Buffer.from([0x00])
  const parts = [
    Buffer.from([3, 3]),
    Buffer.alloc(32, 7),
    Buffer.from([sessionId.length]),
    sessionId,
    Buffer.from([ciphers.length >> 8, ciphers.length & 0xff]),
    ciphers,
    Buffer.from([compression.length]),
    compression,
  ]
  if (options.extensions !== undefined) {
    const length = options.extensionsLength ?? options.extensions.length
    parts.push(Buffer.from([length >> 8, length & 0xff]), options.extensions)
  }
  return Buffer.concat(parts)
}

/** TLS record wrapping a handshake message; lengths can be overridden to build inconsistent records. */
export function helloRecord(body: Buffer, options: {
  readonly handshakeType?: number
  readonly handshakeLength?: number
  readonly recordLength?: number
  readonly version?: readonly [number, number]
} = {}): Buffer {
  const handshake = Buffer.alloc(4 + body.length)
  handshake.writeUInt8(options.handshakeType ?? 1, 0)
  handshake.writeUIntBE(options.handshakeLength ?? body.length, 1, 3)
  body.copy(handshake, 4)
  const record = Buffer.alloc(5 + handshake.length)
  record.writeUInt8(0x16, 0)
  record.writeUInt8(options.version?.[0] ?? 3, 1)
  record.writeUInt8(options.version?.[1] ?? 1, 2)
  record.writeUInt16BE(options.recordLength ?? handshake.length, 3)
  handshake.copy(record, 5)
  return record
}

/** Complete ClientHello record carrying the given extension block. */
export function clientHello(extensions?: Buffer): Buffer {
  return helloRecord(helloBody({ extensions }))
}
