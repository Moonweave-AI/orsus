import { describe, expect, it, vi } from 'vitest'
import { claimDesktopSingleInstance, extractDeepLinkUrl, type DesktopSingleInstanceApplication } from '../src/single-instance.ts'

describe('desktop single-instance ownership', () => {
  it('quits a second process without registering lifecycle work', () => {
    const quit = vi.fn()
    const on = vi.fn()
    const application = {
      requestSingleInstanceLock: () => false,
      quit,
      on,
    } satisfies DesktopSingleInstanceApplication

    expect(claimDesktopSingleInstance(application, vi.fn())).toBe(false)
    expect(quit).toHaveBeenCalledOnce()
    expect(on).not.toHaveBeenCalled()
  })

  it('routes a later launch and its argv deep links to the primary process', () => {
    let secondInstance: ((_event: unknown, argv?: readonly string[]) => void) | undefined
    const focus = vi.fn()
    const application = {
      requestSingleInstanceLock: () => true,
      quit: vi.fn(),
      on: vi.fn((_event: 'second-instance', listener: (_event: unknown, argv?: readonly string[]) => void) => { secondInstance = listener }),
    } satisfies DesktopSingleInstanceApplication

    expect(claimDesktopSingleInstance(application, focus)).toBe(true)
    secondInstance?.({}, ['orsus', 'orsus://auth/callback?code=abc&state=xyz'])
    expect(focus).toHaveBeenCalledExactlyOnceWith(['orsus', 'orsus://auth/callback?code=abc&state=xyz'])
    expect(extractDeepLinkUrl(['orsus', '--flag', 'orsus://auth/callback?code=abc&state=xyz'])).toBe('orsus://auth/callback?code=abc&state=xyz')
    expect(extractDeepLinkUrl(['orsus', 'orsus://open'])).toBe('orsus://open')
    expect(extractDeepLinkUrl(['orsus', 'orsus://open'])).toBe('orsus://open')
    expect(extractDeepLinkUrl(['orsus', '--version'])).toBeUndefined()
  })
})
