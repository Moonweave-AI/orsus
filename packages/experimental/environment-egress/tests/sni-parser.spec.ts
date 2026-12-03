/** TLS ClientHello parser: every malformed or ambiguous encoding is refused, never read as an allowed name. */

import { describe, expect, it } from 'vitest'
import { parseTlsClientHelloSni } from '../src/sni.ts'
import {
  clientHello,
  extension,
  helloBody,
  helloRecord,
  serverNameList,
  sniExtension,
} from './support/client-hello.ts'

function reason(buffer: Buffer): string {
  const parsed = parseTlsClientHelloSni(buffer)
  expect(parsed.kind).toBe('malformed')
  return parsed.kind === 'malformed' ? parsed.reason : ''
}

describe('parseTlsClientHelloSni', () => {
  it('reads one host name and reports record-level states', () => {
    expect(parseTlsClientHelloSni(clientHello(sniExtension('Example.test')))).toEqual({ kind: 'sni', hostname: 'Example.test' })
    expect(parseTlsClientHelloSni(Buffer.alloc(0))).toEqual({ kind: 'need-more' })
    expect(parseTlsClientHelloSni(Buffer.from([0x47, 0x45]))).toEqual({ kind: 'not-tls' })
    expect(parseTlsClientHelloSni(Buffer.from([0x16, 3]))).toEqual({ kind: 'need-more' })
    expect(parseTlsClientHelloSni(helloRecord(helloBody(), { version: [2, 0] }))).toEqual({ kind: 'not-tls' })
    expect(parseTlsClientHelloSni(helloRecord(helloBody(), { version: [3, 9] }))).toEqual({ kind: 'not-tls' })
    expect(parseTlsClientHelloSni(clientHello(sniExtension('a.test')).subarray(0, 20))).toEqual({ kind: 'need-more' })
    expect(parseTlsClientHelloSni(helloRecord(helloBody()))).toEqual({ kind: 'no-sni' })
    expect(parseTlsClientHelloSni(clientHello(extension(0x0010, Buffer.from([0, 0]))))).toEqual({ kind: 'no-sni' })
    expect(parseTlsClientHelloSni(clientHello(extension(0x0000, serverNameList([[1, 'other']]))))).toEqual({ kind: 'no-sni' })
  })

  it('keeps high bytes of a host name so they fail name validation instead of folding into ASCII', () => {
    const parsed = parseTlsClientHelloSni(clientHello(extension(0x0000, serverNameList([[0, 'café.test']]))))
    expect(parsed).toEqual({ kind: 'sni', hostname: 'café.test' })
  })

  it('refuses record and handshake framing it cannot interpret', () => {
    expect(reason(helloRecord(Buffer.alloc(0), { recordLength: 3 }))).toContain('shorter than a handshake header')
    expect(reason(helloRecord(helloBody(), { handshakeType: 2 }))).toContain('not a ClientHello')
    expect(reason(helloRecord(helloBody(), { handshakeLength: 5000 }))).toContain('exceeds record boundary')
  })

  it('refuses truncated fixed fields', () => {
    expect(reason(helloRecord(Buffer.alloc(10)))).toContain('before session id')
    expect(reason(helloRecord(Buffer.alloc(34)))).toContain('missing session id length')
    expect(reason(helloRecord(Buffer.concat([Buffer.alloc(34), Buffer.from([200])])))).toContain('session id truncated')
    expect(reason(helloRecord(Buffer.concat([Buffer.alloc(34), Buffer.from([0])])))).toContain('missing cipher suites length')
    expect(reason(helloRecord(Buffer.concat([Buffer.alloc(34), Buffer.from([0, 0xff, 0xff])])))).toContain('cipher suites truncated')
    expect(reason(helloRecord(Buffer.concat([Buffer.alloc(34), Buffer.from([0, 0, 0])])))).toContain('missing compression')
    expect(reason(helloRecord(Buffer.concat([Buffer.alloc(34), Buffer.from([0, 0, 0, 9])])))).toContain('compression methods truncated')
  })

  it('refuses inconsistent extension framing', () => {
    expect(reason(helloRecord(Buffer.concat([helloBody(), Buffer.from([0])])))).toContain('extensions length truncated')
    expect(reason(helloRecord(helloBody({ extensions: Buffer.alloc(2), extensionsLength: 99 })))).toContain('exceeds handshake boundary')
    expect(reason(helloRecord(helloBody({ extensions: Buffer.concat([sniExtension('a.test'), Buffer.alloc(3)]), extensionsLength: sniExtension('a.test').length })))).toContain('after its extensions')
    expect(reason(clientHello(Buffer.from([0, 0])))).toContain('extension header truncated')
    expect(reason(clientHello(Buffer.from([0, 0, 0, 9, 1])))).toContain('extension payload truncated')
  })

  it('refuses encrypted and repeated server names that a server could read differently', () => {
    expect(reason(clientHello(Buffer.concat([sniExtension('a.test'), extension(0xfe0d, Buffer.alloc(4))])))).toContain('ECH or ESNI')
    expect(reason(clientHello(extension(0xffce, Buffer.alloc(2))))).toContain('ECH or ESNI')
    expect(reason(clientHello(Buffer.concat([sniExtension('a.test'), sniExtension('b.test')])))).toContain('repeats the server_name extension')
  })

  it('refuses malformed server_name lists', () => {
    expect(reason(clientHello(extension(0x0000, Buffer.from([0]))))).toContain('list header truncated')
    expect(reason(clientHello(extension(0x0000, Buffer.from([0, 9, 0]))))).toContain('list length exceeds extension')
    expect(reason(clientHello(extension(0x0000, Buffer.concat([serverNameList([[0, 'a.test']]), Buffer.from([0])]))))).toContain('bytes after its list')
    expect(reason(clientHello(extension(0x0000, Buffer.from([0, 2, 0, 0]))))).toContain('entry header truncated')
    expect(reason(clientHello(extension(0x0000, Buffer.from([0, 5, 0, 0, 9, 1, 1]))))).toContain('hostname payload truncated')
    expect(reason(clientHello(extension(0x0000, serverNameList([[0, 'a.test'], [0, 'b.test']]))))).toContain('repeats the host_name type')
    expect(reason(clientHello(extension(0x0000, serverNameList([[0, '']]))))).toContain('hostname is empty')
  })
})
