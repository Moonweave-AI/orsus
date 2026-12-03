/**
 * Non-intercepting TLS ClientHello SNI inspector (RFC 5246 / RFC 6066 / RFC 8446).
 * Reads only the cleartext ClientHello handshake bytes to extract the `server_name`
 * extension without ever terminating TLS, decrypting traffic, or presenting certificates.
 * @module @moonweaveai/dsh-experimental-environment-egress/sni
 */

/** Result of inspecting buffered leading bytes of a TCP stream for TLS ClientHello SNI. */
export type SniParseResult =
  | { readonly kind: 'need-more' }
  | { readonly kind: 'not-tls' }
  | { readonly kind: 'malformed'; readonly reason: string }
  | { readonly kind: 'no-sni' }
  | { readonly kind: 'sni'; readonly hostname: string }

const TLS_RECORD_HEADER_LEN = 5
const TLS_CONTENT_TYPE_HANDSHAKE = 0x16
const TLS_HANDSHAKE_CLIENT_HELLO = 0x01
const TLS_EXT_SERVER_NAME = 0x0000
/** Encrypted Client Hello (final `0xfe0d`, draft `0xfe08` to `0xfe0c`) and legacy ESNI (`0xffce`) hide the real server name. */
const TLS_EXT_ENCRYPTED_SERVER_NAME = new Set([0xfe08, 0xfe09, 0xfe0a, 0xfe0b, 0xfe0c, 0xfe0d, 0xffce])
const TLS_SNI_HOST_NAME = 0x00

/**
 * Inspect leading bytes of a TCP connection for a TLS ClientHello and extract its SNI hostname.
 * Never decrypts or modifies bytes; the caller forwards the exact original buffer once policy approves.
 * Scans the whole extension block and reports `malformed` for anything a server could read differently from this
 * parser: duplicate or multiple server names, trailing bytes, and encrypted server-name extensions.
 * @param buffer - leading bytes accumulated from the client socket.
 * @returns parsed SNI hostname, `no-sni`, `need-more`, `not-tls`, or `malformed`.
 */
export function parseTlsClientHelloSni(buffer: Buffer): SniParseResult {
  if (buffer.length < 1) return { kind: 'need-more' }
  if (buffer[0] !== TLS_CONTENT_TYPE_HANDSHAKE) return { kind: 'not-tls' }
  if (buffer.length < TLS_RECORD_HEADER_LEN) return { kind: 'need-more' }

  const major = buffer[1] ?? 0
  const minor = buffer[2] ?? 0
  if (major !== 0x03 || minor > 0x04) return { kind: 'not-tls' }

  const recordLen = buffer.readUInt16BE(3)
  if (recordLen < 4) return { kind: 'malformed', reason: 'TLS record payload is shorter than a handshake header.' }

  const totalRecordEnd = TLS_RECORD_HEADER_LEN + recordLen
  if (buffer.length < totalRecordEnd) return { kind: 'need-more' }

  let offset = TLS_RECORD_HEADER_LEN
  const handshakeType = buffer[offset]
  if (handshakeType !== TLS_HANDSHAKE_CLIENT_HELLO) {
    return { kind: 'malformed', reason: 'First TLS handshake message is not a ClientHello.' }
  }
  const handshakeLen = ((buffer[offset + 1] ?? 0) << 16)
    | ((buffer[offset + 2] ?? 0) << 8)
    | (buffer[offset + 3] ?? 0)
  offset += 4

  const handshakeEnd = offset + handshakeLen
  if (handshakeEnd > totalRecordEnd) {
    return { kind: 'malformed', reason: 'TLS ClientHello handshake length exceeds record boundary.' }
  }

  // ClientVersion (2) + Random (32) = 34 bytes
  if (offset + 34 > handshakeEnd) {
    return { kind: 'malformed', reason: 'TLS ClientHello truncated before session id.' }
  }
  offset += 34

  // SessionID
  if (offset + 1 > handshakeEnd) return { kind: 'malformed', reason: 'TLS ClientHello missing session id length.' }
  const sessionIdLen = buffer[offset] ?? 0
  offset += 1 + sessionIdLen
  if (offset > handshakeEnd) return { kind: 'malformed', reason: 'TLS ClientHello session id truncated.' }

  // CipherSuites
  if (offset + 2 > handshakeEnd) return { kind: 'malformed', reason: 'TLS ClientHello missing cipher suites length.' }
  const cipherSuitesLen = buffer.readUInt16BE(offset)
  offset += 2 + cipherSuitesLen
  if (offset > handshakeEnd) return { kind: 'malformed', reason: 'TLS ClientHello cipher suites truncated.' }

  // CompressionMethods
  if (offset + 1 > handshakeEnd) return { kind: 'malformed', reason: 'TLS ClientHello missing compression methods.' }
  const compressionLen = buffer[offset] ?? 0
  offset += 1 + compressionLen
  if (offset > handshakeEnd) return { kind: 'malformed', reason: 'TLS ClientHello compression methods truncated.' }

  // No extensions present
  if (offset === handshakeEnd) return { kind: 'no-sni' }
  if (offset + 2 > handshakeEnd) return { kind: 'malformed', reason: 'TLS ClientHello extensions length truncated.' }

  const extensionsLen = buffer.readUInt16BE(offset)
  offset += 2
  const extensionsEnd = offset + extensionsLen
  if (extensionsEnd > handshakeEnd) {
    return { kind: 'malformed', reason: 'TLS ClientHello extensions length exceeds handshake boundary.' }
  }

  if (extensionsEnd !== handshakeEnd) {
    return { kind: 'malformed', reason: 'TLS ClientHello has bytes after its extensions.' }
  }

  let serverName: SniParseResult | undefined
  while (offset < extensionsEnd) {
    if (offset + 4 > extensionsEnd) return { kind: 'malformed', reason: 'TLS extension header truncated.' }
    const extType = buffer.readUInt16BE(offset)
    const extLen = buffer.readUInt16BE(offset + 2)
    offset += 4
    if (offset + extLen > extensionsEnd) return { kind: 'malformed', reason: 'TLS extension payload truncated.' }

    if (TLS_EXT_ENCRYPTED_SERVER_NAME.has(extType)) {
      return { kind: 'malformed', reason: 'TLS ClientHello carries an encrypted server name extension (ECH or ESNI).' }
    }
    if (extType === TLS_EXT_SERVER_NAME) {
      if (serverName !== undefined) return { kind: 'malformed', reason: 'TLS ClientHello repeats the server_name extension.' }
      serverName = parseServerNameExtension(buffer, offset, offset + extLen)
    }
    offset += extLen
  }

  return serverName ?? { kind: 'no-sni' }
}

function parseServerNameExtension(buffer: Buffer, start: number, end: number): SniParseResult {
  if (start + 2 > end) return { kind: 'malformed', reason: 'SNI server_name list header truncated.' }
  const listLen = buffer.readUInt16BE(start)
  let offset = start + 2
  const listEnd = offset + listLen
  if (listEnd > end) return { kind: 'malformed', reason: 'SNI server_name list length exceeds extension.' }

  if (listEnd !== end) return { kind: 'malformed', reason: 'SNI server_name extension has bytes after its list.' }

  let hostname: string | undefined
  while (offset < listEnd) {
    if (offset + 3 > listEnd) return { kind: 'malformed', reason: 'SNI entry header truncated.' }
    const nameType = buffer[offset]
    const nameLen = buffer.readUInt16BE(offset + 1)
    offset += 3
    if (offset + nameLen > listEnd) return { kind: 'malformed', reason: 'SNI hostname payload truncated.' }
    if (nameType === TLS_SNI_HOST_NAME) {
      if (hostname !== undefined) return { kind: 'malformed', reason: 'SNI server_name list repeats the host_name type.' }
      if (nameLen === 0) return { kind: 'malformed', reason: 'SNI hostname is empty.' }
      hostname = buffer.subarray(offset, offset + nameLen).toString('latin1')
    }
    offset += nameLen
  }

  return hostname === undefined ? { kind: 'no-sni' } : { kind: 'sni', hostname }
}
