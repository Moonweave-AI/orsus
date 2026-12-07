/** Taint sink class and result labels of the bus tools. */

import { describe, expect, it } from 'vitest'
import type { ResultCall } from '@moonweaveai/cantilune-experimental-taint'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { classifyBusSink, labelBusResult } from '../src/classify.ts'

const call = (toolName: string, value: JsonValue | undefined, isError = false): ResultCall => (
  { toolName, input: {}, tool: undefined, effect: undefined, isError, value }
)

describe('bus taint labels', () => {
  it('classifies a send as a sink, bus reads as routine, and other tools as undefined', () => {
    expect(classifyBusSink({ toolName: 'bus_send', input: {}, tool: undefined, effect: undefined })).toBe('external-send')
    expect(classifyBusSink({ toolName: 'bus_thread_read', input: {}, tool: undefined, effect: undefined })).toBe('routine')
    expect(classifyBusSink({ toolName: 'bus_list_threads', input: {}, tool: undefined, effect: undefined })).toBe('routine')
    expect(classifyBusSink({ toolName: 'other_tool', input: {}, tool: undefined, effect: undefined })).toBeUndefined()
  })

  it('labels a thread read by its least trusted envelope and a thread list untrusted', () => {
    expect(labelBusResult(call('bus_thread_read', { envelopes: [{ trust: 'internal' }, { trust: 'internal' }] }))).toBe('internal')
    expect(labelBusResult(call('bus_thread_read', { envelopes: [{ trust: 'internal' }, { trust: 'untrusted' }] }))).toBe('untrusted')
    expect(labelBusResult(call('bus_thread_read', { envelopes: [{ trust: 'internal' }, {}] }))).toBe('untrusted')
    expect(labelBusResult(call('bus_thread_read', { envelopes: [] }))).toBe('untrusted')
    expect(labelBusResult(call('bus_thread_read', { other: 1 }))).toBe('untrusted')
    expect(labelBusResult(call('bus_thread_read', 'text'))).toBe('untrusted')
    expect(labelBusResult(call('bus_list_threads', { threads: [] }))).toBe('untrusted')
  })

  it('leaves other tools and failed calls to other labelers', () => {
    expect(labelBusResult(call('bus_send', {}))).toBeUndefined()
    expect(labelBusResult(call('bus_thread_read', undefined, true))).toBeUndefined()
  })
})
