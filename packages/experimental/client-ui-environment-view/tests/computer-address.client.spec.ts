/** A computer address opens a computer Session that exists before it creates one. */
import { describe, expect, it } from 'vitest'
import { pickComputerSession, placeOfAddress, type ComputerSessionList, type ComputerSessionStatuses } from '../src/client/computer-address.ts'
import { sid } from './support/client-fakes.client.ts'

interface Row { id: string; updatedAt: number; running?: boolean; origin?: string; values?: Record<string, unknown> }

const listOf = (...rows: Row[]): ComputerSessionList => ({
  phase: 'ready',
  ids: rows.map(row => sid(row.id)),
  byId: Object.fromEntries(rows.map(row => [row.id, row])),
  projectionsBySession: Object.fromEntries(rows.map(row => [row.id, { values: row.values ?? {} }])),
})

const NONE: ComputerSessionStatuses = new Map()
const pick = (list: ComputerSessionList, statuses = NONE, excluded: string[] = []) =>
  pickComputerSession(list, statuses, new Set(excluded.map(sid)))?.sessionId

describe('pickComputerSession', () => {
  const tab = { computerUse: 'tab' }

  it('prefers the newest running or waiting computer Session over a newer finished one', () => {
    const finished = { id: 'finished', updatedAt: 9, values: tab }
    expect(pick(listOf(finished, { id: 'running', updatedAt: 2, running: true, values: tab }))).toBe('running')
    expect(pick(listOf(finished, { id: 'asks', updatedAt: 3, values: { ...tab, sessionActivity: { openApprovals: 1 } } }))).toBe('asks')
    expect(pick(listOf(finished, { id: 'signin', updatedAt: 3, values: { ...tab, computerSignIn: true } }))).toBe('signin')
    expect(pick(
      listOf(finished, { id: 'question', updatedAt: 1, values: tab }),
      new Map([[sid('question'), { running: false, pendingInteraction: { kind: 'question' } }]]),
    )).toBe('question')
    expect(pick(listOf(finished, { id: 'older', updatedAt: 1, running: true, values: tab },
      { id: 'newer', updatedAt: 2, running: true, values: tab }))).toBe('newer')
  })

  it('falls back to the newest computer Session and skips Sessions that are not listed as one', () => {
    const list = listOf(
      { id: 'chat', updatedAt: 20, running: true },
      { id: 'child', updatedAt: 19, origin: 'subagent', values: tab },
      { id: 'resident-a', updatedAt: 18, values: tab },
      { id: 'archived', updatedAt: 17, values: tab },
      { id: 'old', updatedAt: 1, values: tab },
      { id: 'recent', updatedAt: 2, values: { computerUse: 'own' } },
    )
    expect(pick(list, NONE, ['archived'])).toBe('recent')
    expect(pick(listOf({ id: 'chat', updatedAt: 1 }))).toBeUndefined()
  })

  it('keeps to the computer the address names', () => {
    const list = listOf({ id: 'tab', updatedAt: 2, values: tab }, { id: 'vm', updatedAt: 1, values: { computerUse: 'own' } })
    expect(pickComputerSession(list, NONE, new Set(), placeOfAddress('vm'))).toEqual({ sessionId: 'vm', place: 'own' })
    expect(pickComputerSession(list, NONE, new Set(), placeOfAddress('screen'))).toBeUndefined()
    expect([placeOfAddress('browser'), placeOfAddress(undefined)]).toEqual(['tab', undefined])
  })
})
