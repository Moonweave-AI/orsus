import protobuf from 'protobufjs'
import { parseFragment } from 'parse5'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { FeedAccountError } from '../src/account-errors.ts'
import { textContent, walkNodes } from '../src/html-nodes.ts'
import { parseStoredGrant } from '../src/native-grant-account.ts'
import { callBeRealUnary } from '../src/platform-batches/wave7/bereal-native-rpc.ts'
import { httpsUrlOnHost, plainHttpsUrl } from '../src/value-readers.ts'

describe('html node walking', () => {
  it('reads text through comments and omits a skipped subtree with its descendants', () => {
    const tree = parseFragment('<p>a<!--hidden--><b>b</b><i>skip<u>deep</u></i>c</p>')
    expect(textContent(tree)).toBe('abskipdeepc')
    const names = [...walkNodes(tree, node => node.nodeName === 'i')].map(node => node.nodeName)
    expect(names).toEqual(['#document-fragment', 'p', '#text', '#comment', 'b', '#text', '#text'])
    expect(textContent([...walkNodes(tree)].find(node => node.nodeName === '#comment')!)).toBe('')
  })
})

describe('URL readers', () => {
  it('accepts an HTTPS URL on the host or a subdomain and refuses everything else', () => {
    expect(httpsUrlOnHost('https://a.example.com/x', 'example.com')).toBe('https://a.example.com/x')
    expect(httpsUrlOnHost('not a url', 'example.com')).toBeUndefined()
    expect(httpsUrlOnHost('http://example.com/', 'example.com')).toBeUndefined()
    expect(httpsUrlOnHost('https://u:p@example.com/', 'example.com')).toBeUndefined()
    expect(httpsUrlOnHost('https://evilexample.com/', 'example.com')).toBeUndefined()
  })

  it('accepts a plain HTTPS URL and refuses credentials, ports, other schemes, and unparsable input', () => {
    expect(plainHttpsUrl('https://example.com/p')?.href).toBe('https://example.com/p')
    for (const value of ['nope', 'http://example.com/', 'https://u@example.com/', 'https://:p@example.com/', 'https://example.com:8443/']) {
      expect(plainHttpsUrl(value)).toBeUndefined()
    }
  })
})

describe('BeReal unary call', () => {
  const root = protobuf.parse('syntax = "proto3"; message Req { string a = 1; } message Res { string b = 1; }').root
  const messages = { root, requestType: 'Req', responseType: 'Res', values: { a: 'x' }, schema: z.object({ b: z.string().min(1) }) }
  const request = { method: 'state' as never, headers: {}, signal: new AbortController().signal, maxResponseBytes: 8 }
  const reply = (fields: object) => async () => root.lookupType('Res').encode(root.lookupType('Res').create(fields)).finish()

  it('returns a reply that fits the bound and matches the schema', async () => {
    await expect(callBeRealUnary(messages, reply({ b: 'ok' }), request)).resolves.toEqual({ b: 'ok' })
  })

  it('reports a protocol error for an oversized, undecodable, or invalid reply', async () => {
    const protocol = new FeedAccountError('protocol')
    await expect(callBeRealUnary(messages, reply({ b: 'much too long' }), request)).rejects.toThrow(protocol)
    await expect(callBeRealUnary(messages, async () => new Uint8Array([0x0a, 0x7f]), request)).rejects.toThrow(protocol)
    await expect(callBeRealUnary(messages, reply({}), request)).rejects.toThrow(protocol)
  })
})

describe('stored native grant validation', () => {
  const schema = z.object({ revision: z.string() })

  it('returns the payload of a valid grant record and nothing when no record exists', () => {
    expect(parseStoredGrant(undefined, schema)).toBeUndefined()
    expect(parseStoredGrant({ kind: 'grant', payload: { revision: 'r' } }, schema)).toEqual({ revision: 'r' })
  })

  it('reports a storage error for a foreign record kind, an invalid payload, or a failed invariant', () => {
    const storage = new FeedAccountError('storage')
    expect(() => parseStoredGrant({ kind: 'secret', payload: { revision: 'r' } } as never, schema)).toThrow(storage)
    expect(() => parseStoredGrant({ kind: 'grant', payload: { revision: 1 } }, schema)).toThrow(storage)
    expect(() => parseStoredGrant({ kind: 'grant', payload: { revision: 'r' } }, schema, () => false)).toThrow(storage)
  })
})
