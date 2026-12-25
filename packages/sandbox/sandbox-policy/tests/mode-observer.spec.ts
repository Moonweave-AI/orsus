import { Context } from '@moonweaveai/cordis'
import { Session, SessionId, SessionLogOffset } from '@moonweaveai/orsus-session'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import { describe, expect, it, vi } from 'vitest'
import { observeSandboxModes } from '../src/mode-observer.ts'
import { setSandboxMode } from '../src/session-mode.ts'

const session = { id: 's1' } as Session
const modeEvent = (mode: unknown) => ({ type: 'sandbox/mode', data: { mode } })

function host(persistence?: unknown) {
  const ctx = new Context()
  if (persistence !== undefined) ctx.provide('sessionPersistence' as never, persistence as never)
  return ctx
}

const logOf = (events: readonly unknown[]) => {
  const close = vi.fn(async () => {})
  return { close, persistence: { open: async () => ({ read: async () => ({ events }), close }) } }
}

describe('observeSandboxModes', () => {
  it('reads the last valid mode of the persisted log and closes it', async () => {
    const { persistence, close } = logOf([modeEvent('read-only'), modeEvent('workspace-write'), modeEvent('everything')])
    const observer = observeSandboxModes(host(persistence), { label: 'test.mode', registerProjection: false })
    await expect(observer.read(session, new AbortController().signal)).resolves.toBe('workspace-write')
    expect(close).toHaveBeenCalledOnce()
  })

  it('prefers a live event, and stops hearing them once disposed', async () => {
    const ctx = host()
    const observer = observeSandboxModes(ctx, { label: 'test.mode', registerProjection: false })
    await expect(observer.read(session)).resolves.toBeUndefined()
    ctx.emit('session/event', session, modeEvent('read-only') as never)
    await expect(observer.read(session)).resolves.toBe('read-only')
    observer.dispose()
    ctx.emit('session/event', session, modeEvent('danger-full-access') as never)
    await expect(observer.read(session)).resolves.toBe('read-only')
  })

  it('reads an unset or a logged mode without a caller signal', async () => {
    const empty = observeSandboxModes(host(logOf([]).persistence), { label: 'test.mode', registerProjection: false })
    await expect(empty.read(session)).resolves.toBeUndefined()
    const logged = observeSandboxModes(host(logOf([modeEvent('read-only')]).persistence), { label: 'test.mode', registerProjection: false })
    await expect(logged.read(session)).resolves.toBe('read-only')
  })

  it('registers the projection it was asked for and validates restored state', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionProjectionRegistry)
    const observer = observeSandboxModes(ctx, { label: 'test.mode', registerProjection: true })
    const logged = Session.create(SessionId('mode-projection'))
    await vi.waitFor(() => { expect(ctx.sessionProjections.stateOf(logged, 'sandboxMode')).toBeNull() })
    setSandboxMode(logged, 'read-only')
    await expect(observer.read(logged)).resolves.toBe('read-only')

    const restored = (val: unknown) => ctx.sessionProjections.restore(
      { sandboxMode: { ver: 1, seq: -1, val } }, [], SessionLogOffset(0), logged.header, SessionLogOffset(0),
    ).checkpoint.sandboxMode?.val
    expect(restored('workspace-write')).toBe('workspace-write')
    expect(restored(null)).toBeNull()
    expect(() => restored('everything')).toThrow('invalid sandboxMode projection state')
    observer.dispose()
  })

  it('treats a missing Session as unset and passes other open failures on', async () => {
    const failing = (name: string) => ({ open: async () => { throw Object.assign(new Error(name), { name }) } })
    const missing = observeSandboxModes(host(failing('SessionNotFoundError')), { label: 'test.mode', registerProjection: false })
    await expect(missing.read(session)).resolves.toBeUndefined()
    const broken = observeSandboxModes(host(failing('CorruptLog')), { label: 'test.mode', registerProjection: false })
    await expect(broken.read(session)).rejects.toThrow('CorruptLog')
  })
})
