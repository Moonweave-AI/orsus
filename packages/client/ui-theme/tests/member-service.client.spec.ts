/* oxlint-disable typescript/unbound-method -- vi.fn spies are asserted on their mock, not called. */
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_APPEARANCE } from '../src/member-appearance.ts'
import { DEFAULT_THEME_SPEC, type ThemeSpec } from '../src/theme-spec.ts'
import { MemberAppearanceService, mergeAppearance, type MemberPort, type MemberView, type Outcome, type StoredTheme } from '../src/client/member-service.ts'

const view = (revision: number, over: Partial<MemberView> = {}): MemberView =>
  ({ revision, appearance: DEFAULT_APPEARANCE, themes: [], ...over })
const ok = <T>(value: T): Outcome<T> => ({ ok: true, value })
const refused = (code: string): Outcome<never> => ({ ok: false, code, message: `no ${code}` })

const stored = (name: string, spec: ThemeSpec): StoredTheme => ({ id: 'custom:a', name, spec })

function port(over: Partial<MemberPort> = {}): MemberPort {
  return {
    get: vi.fn<MemberPort['get']>(async () => ok(view(1))),
    update: vi.fn<MemberPort['update']>(async (patch, revision) =>
      ok(view(revision + 1, { appearance: mergeAppearance(DEFAULT_APPEARANCE, patch.appearance) }))),
    reset: vi.fn<MemberPort['reset']>(async revision => ok(view(revision + 1))),
    saveTheme: vi.fn<MemberPort['saveTheme']>(async (theme, revision) =>
      ok({ theme: stored(theme.name, theme.spec), view: view(revision + 1, { themes: [stored(theme.name, theme.spec)] }) })),
    deleteTheme: vi.fn<MemberPort['deleteTheme']>(async (_id, revision) => ok(view(revision + 1))),
    ...over,
  }
}

describe('MemberAppearanceService', () => {
  it('loads, notifies subscribers, and ignores an older answer', async () => {
    const p = port()
    const service = new MemberAppearanceService(p)
    const seen = vi.fn()
    const off = service.subscribe(seen)
    expect(service.getSnapshot().status).toBe('loading')
    await service.load()
    expect(service.getSnapshot()).toMatchObject({ status: 'ready', view: { revision: 1 } })
    vi.mocked(p.get).mockResolvedValueOnce(ok(view(0)))
    await service.load()
    expect(service.getSnapshot().view?.revision).toBe(1)
    off()
    await service.load()
    expect(seen).toHaveBeenCalledTimes(1)
  })

  it('reports an unavailable Host and keeps a held view when a later read fails', async () => {
    const down = new MemberAppearanceService(port({ get: async () => refused('gateway/internal') }))
    await down.load()
    expect(down.getSnapshot()).toEqual({ status: 'unavailable' })
    const flaky = port()
    const service = new MemberAppearanceService(flaky)
    await service.load()
    vi.mocked(flaky.get).mockResolvedValueOnce(refused('transport'))
    await service.load()
    expect(service.getSnapshot().status).toBe('ready')
  })

  it('shows an update at once and writes it at the held revision', async () => {
    const p = port()
    const service = new MemberAppearanceService(p)
    await service.load()
    const pending = service.update({ shape: 'round', typography: { baseSize: 16 } })
    expect(service.getSnapshot().view?.appearance).toMatchObject({ shape: 'round', typography: { baseSize: 16, uiFont: 'sans' } })
    await pending
    expect(p.update).toHaveBeenCalledWith({ appearance: { shape: 'round', typography: { baseSize: 16 } } }, 1)
    expect(service.getSnapshot().view?.revision).toBe(2)
    await service.reset()
    expect(p.reset).toHaveBeenCalledWith(2)
    const early = new MemberAppearanceService(p)
    await early.update({ density: 'compact' })
    expect(p.update).toHaveBeenLastCalledWith({ appearance: { density: 'compact' } }, 0)
    await new MemberAppearanceService(p).reset()
    expect(p.reset).toHaveBeenLastCalledWith(0)
  })

  it('re-reads and retries once after a stale revision, then reports a second refusal', async () => {
    const p = port()
    const service = new MemberAppearanceService(p)
    await service.load()
    vi.mocked(p.update).mockResolvedValueOnce(refused('member-preferences/conflict'))
    vi.mocked(p.get).mockResolvedValueOnce(ok(view(5)))
    await service.update({ motion: 'on' })
    expect(p.update).toHaveBeenLastCalledWith({ appearance: { motion: 'on' } }, 5)
    expect(service.getSnapshot().view?.revision).toBe(6)
    expect(service.getSnapshot().error).toBeUndefined()
    vi.mocked(p.update).mockResolvedValue(refused('member-preferences/conflict'))
    await service.update({ motion: 'off' })
    expect(service.getSnapshot().error).toBe('no member-preferences/conflict')
    vi.mocked(p.update).mockResolvedValueOnce(refused('member-preferences/rejected'))
    await service.update({ motion: 'off' })
    expect(service.getSnapshot().error).toBe('no member-preferences/rejected')
  })

  it('creates and deletes themes and reports refusals', async () => {
    const p = port()
    const service = new MemberAppearanceService(p)
    await service.load()
    expect(await service.saveTheme({ name: 'Night', spec: DEFAULT_THEME_SPEC })).toEqual({ theme: { id: 'custom:a', name: 'Night', spec: DEFAULT_THEME_SPEC } })
    expect(service.getSnapshot().view?.themes).toHaveLength(1)
    expect(await service.deleteTheme('custom:a')).toBeUndefined()
    vi.mocked(p.saveTheme).mockResolvedValueOnce(refused('member-preferences/rejected'))
    expect(await service.saveTheme({ name: 'x', spec: DEFAULT_THEME_SPEC })).toEqual({ error: 'no member-preferences/rejected' })
    vi.mocked(p.deleteTheme).mockResolvedValueOnce(refused('member-preferences/rejected'))
    expect(await service.deleteTheme('custom:z')).toBe('no member-preferences/rejected')
  })

  it('re-reads only for a revision it has not seen', async () => {
    const p = port()
    const service = new MemberAppearanceService(p)
    service.changed(1)
    await vi.waitFor(() => { expect(service.getSnapshot().status).toBe('ready') })
    service.changed(1)
    service.changed(0)
    expect(p.get).toHaveBeenCalledTimes(1)
    service.changed(2)
    expect(p.get).toHaveBeenCalledTimes(2)
  })

  it('resets fullWidthByDefault cleanly when resetting appearance', async () => {
    const p = port({
      get: vi.fn<MemberPort['get']>(async () => ok(view(1, { appearance: { ...DEFAULT_APPEARANCE, fullWidthByDefault: true } }))),
    })
    const service = new MemberAppearanceService(p)
    await service.load()
    expect(service.getSnapshot().view?.appearance.fullWidthByDefault).toBe(true)
    await service.reset()
    expect(service.getSnapshot().view?.appearance.fullWidthByDefault).toBe(false)
  })
})
