/**
 * Pure-Node ASN.1 DER X.509 v3 self-signed certificate generator for loopback TLS tests.
 * Requires no external `openssl` binary and supports DNS SAN entries so tests verify real
 * end-to-end TLS handshakes and SNI matching with `rejectUnauthorized: true`.
 */

import { createHash, generateKeyPairSync, sign } from 'node:crypto'

export interface TestTlsCertificate {
  readonly keyPem: string
  readonly certPem: string
  readonly fingerprint256: string
}

function derLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len])
  const bytes: number[] = []
  let remaining = len
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff)
    remaining >>= 8
  }
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content])
}

function derSequence(...items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items))
}

function derSet(...items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items))
}

function derInteger(bytes: Buffer): Buffer {
  const first = bytes[0] ?? 0
  const padded = (first & 0x80) !== 0 ? Buffer.concat([Buffer.from([0x00]), bytes]) : bytes
  return derTag(0x02, padded)
}

function derBitString(bytes: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), bytes]))
}

function derOctetString(bytes: Buffer): Buffer {
  return derTag(0x04, bytes)
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number)
  const first = parts[0] ?? 0
  const second = parts[1] ?? 0
  const out: number[] = [first * 40 + second]
  for (let i = 2; i < parts.length; i++) {
    const val = parts[i] ?? 0
    if (val < 128) {
      out.push(val)
    } else {
      const encoded: number[] = [val & 0x7f]
      let rem = val >> 7
      while (rem > 0) {
        encoded.unshift((rem & 0x7f) | 0x80)
        rem >>= 7
      }
      out.push(...encoded)
    }
  }
  return derTag(0x06, Buffer.from(out))
}

function derUtf8(text: string): Buffer {
  return derTag(0x0c, Buffer.from(text, 'utf8'))
}

function derUtcTime(date: Date): Buffer {
  const yy = String(date.getUTCFullYear() % 100).padStart(2, '0')
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(date.getUTCDate()).padStart(2, '0')
  const hh = String(date.getUTCHours()).padStart(2, '0')
  const mi = String(date.getUTCMinutes()).padStart(2, '0')
  const ss = String(date.getUTCSeconds()).padStart(2, '0')
  return derTag(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'))
}

function derName(cn: string): Buffer {
  return derSequence(derSet(derSequence(derOid('2.5.4.3'), derUtf8(cn))))
}

function derSanExtension(dnsNames: readonly string[]): Buffer {
  const entries = dnsNames.map(name => derTag(0x82, Buffer.from(name, 'ascii')))
  // Add 127.0.0.1 iPAddress SAN (tag 0x87)
  entries.push(derTag(0x87, Buffer.from([127, 0, 0, 1])))
  const sanValue = derSequence(...entries)
  return derSequence(derOid('2.5.29.17'), derOctetString(sanValue))
}

function derBasicConstraintsCa(): Buffer {
  const value = derSequence(Buffer.from([0x01, 0x01, 0xff])) // cA = TRUE
  return derSequence(derOid('2.5.29.19'), Buffer.from([0x01, 0x01, 0xff]), derOctetString(value))
}

function toPem(label: string, der: Buffer): string {
  const b64 = der.toString('base64')
  const lines = b64.match(/.{1,64}/g) ?? []
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`
}

function formatFingerprint256(der: Buffer): string {
  const hex = createHash('sha256').update(der).digest('hex').toUpperCase()
  return hex.match(/.{2}/g)?.join(':') ?? hex
}

/** Generate a real ECDSA P-256 self-signed X.509 v3 certificate covering `dnsNames` and `127.0.0.1`. */
export function createLoopbackTlsCertificate(dnsNames: readonly string[]): TestTlsCertificate {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const spkiDer = publicKey.export({ format: 'der', type: 'spki' })
  const keyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()

  const ecdsaSha256Alg = derSequence(derOid('1.2.840.10045.4.3.2'))
  const now = new Date(Date.now() - 60_000)
  const future = new Date(Date.now() + 24 * 60 * 60 * 1000)
  const cn = dnsNames[0] ?? 'localhost'

  const tbs = derSequence(
    derTag(0xa0, derInteger(Buffer.from([0x02]))), // version v3 (2)
    derInteger(Buffer.from([0x01, 0x23, 0x45, 0x67])), // serial
    ecdsaSha256Alg,
    derName(cn),
    derSequence(derUtcTime(now), derUtcTime(future)),
    derName(cn),
    spkiDer,
    derTag(0xa3, derSequence(derBasicConstraintsCa(), derSanExtension(dnsNames))),
  )

  const signature = sign('sha256', tbs, privateKey)
  const certDer = derSequence(tbs, ecdsaSha256Alg, derBitString(signature))

  return {
    keyPem,
    certPem: toPem('CERTIFICATE', certDer),
    fingerprint256: formatFingerprint256(certDer),
  }
}
