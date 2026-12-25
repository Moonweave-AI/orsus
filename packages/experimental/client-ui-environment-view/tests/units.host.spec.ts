/** Mailbox ordering, input ranges, configuration, and errors of the environment view. */
import { describe, expect, it, vi } from 'vitest'
import { providerForSource } from '../src/computer-charter.ts'
import { Config } from '../src/config.ts'
import { EnvironmentViewError } from '../src/errors.ts'
import { isAcceptableInput } from '../src/input.ts'
import { FrameMailbox } from '../src/mailbox.ts'
import { normalizeNavigationUrl, virtualKeyCode } from '../src/cdp.ts'
import type { ViewFrame, ViewInput } from '../src/types.ts'

const limits = { maxTextChars: 8, maxVncChunkBytes: 6 }
const frame = (data: string): ViewFrame => ({ type: 'frame', data, width: 1, height: 1 })

async function take(mailbox: FrameMailbox, count: number, signal = new AbortController().signal): Promise<ViewFrame[]> {
  const out: ViewFrame[] = []
  for await (const next of mailbox.drain(signal)) {
    out.push(next)
    if (out.length === count) break
  }
  return out
}

describe('FrameMailbox', () => {
  it('keeps order and replaces a waiting screencast frame with the newest', async () => {
    const mailbox = new FrameMailbox(10, () => {})
    mailbox.push(frame('a'))
    mailbox.push({ type: 'waiting' })
    mailbox.push(frame('b'))
    expect(mailbox.size).toBe(2)
    expect(await take(mailbox, 2)).toEqual([frame('b'), { type: 'waiting' }])
  })

  it('reports pressure at the high-water mark and signals low water once drained', async () => {
    const onLow = vi.fn()
    const mailbox = new FrameMailbox(2, onLow)
    expect(mailbox.push({ type: 'waiting' })).toBe(false)
    expect(mailbox.push({ type: 'waiting' })).toBe(true)
    await take(mailbox, 2)
    expect(onLow).toHaveBeenCalledOnce()
  })

  it('wakes a waiting consumer on push and on abort, and drops frames after the end', async () => {
    const mailbox = new FrameMailbox(10, () => {})
    const abort = new AbortController()
    const pending = take(mailbox, 1, abort.signal)
    mailbox.push({ type: 'waiting' })
    expect(await pending).toEqual([{ type: 'waiting' }])
    const idle = (async () => { for await (const _ of mailbox.drain(abort.signal)) { /* nothing queued */ } })()
    abort.abort()
    await idle
    mailbox.end()
    expect(mailbox.push({ type: 'waiting' })).toBe(false)
    expect(mailbox.size).toBe(0)
  })

  it('ends after the queued frames and rethrows the failure once', async () => {
    const mailbox = new FrameMailbox(10, () => {})
    mailbox.push({ type: 'waiting' })
    mailbox.end(new Error('first'))
    mailbox.end(new Error('second'))
    const seen: ViewFrame[] = []
    await expect((async () => { for await (const next of mailbox.drain(new AbortController().signal)) seen.push(next) })()).rejects.toThrow('first')
    expect(seen).toEqual([{ type: 'waiting' }])
  })

  it('finishes cleanly when ended without a failure', async () => {
    const mailbox = new FrameMailbox(10, () => {})
    mailbox.end()
    expect(await take(mailbox, 1)).toEqual([])
  })
})

describe('isAcceptableInput', () => {
  const pointer: ViewInput = { type: 'pointer', action: 'down', x: 10, y: 20, button: 'left', clicks: 1, modifiers: 2 }
  const wheel: ViewInput = { type: 'wheel', x: 1, y: 2, deltaX: 3, deltaY: -4, modifiers: 0 }
  const key: ViewInput = { type: 'key', action: 'down', key: 'a', code: 'KeyA', modifiers: 8, text: 'a' }

  it('accepts well-formed input of every kind', () => {
    const bareKey: ViewInput = { type: 'key', action: 'down', key: 'a', code: 'KeyA', modifiers: 8 }
    const accepted: ViewInput[] = [
      pointer, wheel, key, bareKey, { type: 'text', text: '12345678' }, { type: 'vnc', data: 'AAAAAAAA' },
      { type: 'viewport', width: 360, height: 720 },
      { type: 'navigate', url: 'https://example.com' },
      { type: 'browser-nav', action: 'back' },
      { type: 'browser-nav', action: 'forward' },
      { type: 'browser-nav', action: 'reload' },
      { type: 'select-tab', targetId: 'target-1' },
    ]
    for (const input of accepted) {
      expect(isAcceptableInput(input, limits)).toBe(true)
    }
  })

  it.each<[string, ViewInput]>([
    ['hidden viewport', { type: 'viewport', width: 0, height: 8 }],
    ['fractional viewport', { type: 'viewport', width: 360, height: 0.5 }],
    ['oversized viewport', { type: 'viewport', width: 100000, height: 800 }],
    ['negative pointer', { ...pointer, x: -1 }],
    ['non-finite pointer', { ...pointer, y: Number.NaN }],
    ['huge pointer', { ...pointer, x: 1e9 }],
    ['fractional clicks', { ...pointer, clicks: 1.5 }],
    ['too many clicks', { ...pointer, clicks: 4 }],
    ['unknown modifiers', { ...pointer, modifiers: 16 }],
    ['negative wheel position', { ...wheel, x: -1 }],
    ['huge wheel delta', { ...wheel, deltaY: 1e9 }],
    ['wheel modifiers', { ...wheel, modifiers: -1 }],
    ['long key', { ...key, key: 'k'.repeat(65) }],
    ['long code', { ...key, code: 'k'.repeat(65) }],
    ['long text', { ...key, text: 'k'.repeat(65) }],
    ['key modifiers', { ...key, modifiers: 99 }],
    ['long input text', { type: 'text', text: '123456789' }],
    ['long vnc chunk', { type: 'vnc', data: 'AAAAAAAAA' }],
    ['empty navigate url', { type: 'navigate', url: '   ' }],
    ['control chars in navigate url', { type: 'navigate', url: 'https://example.com\nfoo' }],
    ['empty select-tab id', { type: 'select-tab', targetId: '' }],
  ])('rejects %s', (_, input) => {
    expect(isAcceptableInput(input, limits)).toBe(false)
  })
})

describe('normalizeNavigationUrl', () => {
  it('defaults localhost/loopback to http and public hostnames to https', () => {
    expect(normalizeNavigationUrl('localhost:3000/app')).toBe('http://localhost:3000/app')
    expect(normalizeNavigationUrl('127.0.0.1:8080')).toBe('http://127.0.0.1:8080')
    expect(normalizeNavigationUrl('example.com/docs')).toBe('https://example.com/docs')
    expect(normalizeNavigationUrl('https://openai.com')).toBe('https://openai.com')
  })
})

describe('virtualKeyCode', () => {
  it('maps letters, digits, and named keys, and leaves text keys alone', () => {
    expect(virtualKeyCode('KeyA')).toBe(65)
    expect(virtualKeyCode('Digit7')).toBe(55)
    expect(virtualKeyCode('Enter')).toBe(13)
    expect(virtualKeyCode('BracketLeft')).toBeUndefined()
  })
})

describe('Config', () => {
  it('fills the documented defaults', () => {
    expect(Config({})).toMatchObject({ maxTakeoverMinutes: 60, maxViewers: 4, vncPort: 5900, relayCommand: 'node', exemptTools: [] })
  })

  it.each([
    { maxTakeoverMinutes: 0 }, { maxTakeoverMinutes: 24 * 60 + 1 }, { screencastQuality: 101 }, { vncPort: 70000 },
    { relayCommand: ' ' }, { exemptTools: [''] }, { maxViewers: 1.5 },
  ])('rejects %j', (value) => {
    expect(() => Config(value)).toThrow()
  })
})

describe('EnvironmentViewError', () => {
  it('names its class and keeps the cause', () => {
    const cause = new Error('inner')
    const error = new EnvironmentViewError('failed', 'VIEW_CONNECT', { cause })
    expect(error).toMatchObject({ name: 'EnvironmentViewError', code: 'VIEW_CONNECT', message: 'failed', cause })
  })
})

describe('where a new Agent computer runs', () => {
  const readiness = (runtime: string | undefined, otherProviders: string[] = []) =>
    ({ runtime, otherProviders, canProvisionLocalContainer: true }) as never

  it('names the provider of the chosen place', () => {
    expect(providerForSource('local-docker', readiness('Apple container'))).toBe('apple-container')
    expect(providerForSource('local-docker', readiness(undefined))).toBe('docker')
    expect(providerForSource('remote-ssh', readiness(undefined))).toBe('ssh')
    expect(providerForSource('cloud', readiness(undefined, ['ssh', 'acme-cloud']))).toBe('acme-cloud')
    expect(providerForSource('cloud', readiness(undefined, ['ssh']))).toBe('cloud')
  })
})
