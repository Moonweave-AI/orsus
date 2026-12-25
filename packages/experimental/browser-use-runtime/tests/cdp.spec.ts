/** Which CDP frames the gateway accepts from a peer. */
import { expect, it } from 'vitest'
import { parseCdpMessage } from '../src/cdp.ts'

it.each([
  ['text that is not JSON', '{'],
  ['a JSON value that is not an object', '[1]'],
  ['a negative id', '{"id":-1}'],
  ['a fractional id', '{"id":1.5}'],
  ['an empty method', '{"method":""}'],
  ['an empty session id', '{"id":1,"sessionId":""}'],
  ['parameters that are not an object', '{"method":"A.b","params":1}'],
  ['a result that is not an object', '{"id":1,"result":"ok"}'],
  ['an error without its code and message', '{"id":1,"error":"boom"}'],
  ['a frame that is both a reply and an event', '{"id":1,"method":"A.b"}'],
  ['a frame that is neither', '{}'],
])('drops %s', (_label, text) => {
  expect(parseCdpMessage(text)).toBeUndefined()
})

it('keeps a reply and an event with their session', () => {
  expect(parseCdpMessage('{"id":2,"result":{"ok":true},"sessionId":"s"}')).toEqual({ id: 2, result: { ok: true }, sessionId: 's' })
  expect(parseCdpMessage('{"method":"Page.loaded","params":{}}')).toEqual({ method: 'Page.loaded', params: {} })
})
