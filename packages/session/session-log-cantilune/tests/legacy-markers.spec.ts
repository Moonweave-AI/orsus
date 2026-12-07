/** Released and current delivery markers share one exact-format upload watermark. */
import { expect, it } from 'vitest'
import { Session, SessionId, SessionLogOffset, SessionSeq } from '@moonweaveai/cantilune-session'
import { acceptedThrough } from '../src/index.ts'

it('folds mixed historical and current markers incrementally and after detached restoration', () => {
  const session = Session.create(SessionId('mixed-delivery-watermarks'))
  const start = session.append('turn/start', { turn: 1 })
  const first = session.append('session-log-deepseek/delivery-accepted', { sessionId: session.id,
    sessionFormatVersion: session.header.version, throughSeq: SessionSeq(0) })
  expect(acceptedThrough(session)).toBe(0)
  const second = session.append('session-log-cantilune/delivery-accepted', { sessionId: session.id,
    sessionFormatVersion: session.header.version, throughSeq: SessionSeq(1) })
  expect(acceptedThrough(session)).toBe(1)
  const third = session.append('session-log-deepseek/delivery-accepted', { sessionId: session.id,
    sessionFormatVersion: session.header.version, throughSeq: SessionSeq(2) })
  expect(acceptedThrough(session)).toBe(2)
  const restored = Session.fromRestore(session.id, [start, first, second, third], session.header, SessionLogOffset(0), 'detached')
  expect(acceptedThrough(restored)).toBe(2)
})

it('does not activate historical markers for another format generation or inherited account', () => {
  const session = Session.create(SessionId('delivery-format-owner'))
  session.append('turn/start', { turn: 1 })
  session.append('session-log-deepseek/delivery-accepted', { sessionId: session.id,
    sessionFormatVersion: 3, throughSeq: SessionSeq(99) })
  session.append('session-log-deepseek/delivery-accepted', { sessionId: SessionId('ancestor'),
    sessionFormatVersion: session.header.version, throughSeq: SessionSeq(0) })
  expect(acceptedThrough(session)).toBe(-1)
})
