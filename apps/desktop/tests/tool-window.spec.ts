import type { BrowserWindow } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { guardToolWindow, toolWindowOptions } from '../src/tool-window.ts'

describe('tool windows', () => {
  it('admits only empty windows with a tool window name, without a preload script', () => {
    const options = toolWindowOptions({ url: 'about:blank', frameName: 'orsus-tool-3' }, '#fff')
    expect(options).toMatchObject({ width: 650, height: 640, backgroundColor: '#fff', webPreferences: { sandbox: true, nodeIntegration: false } })
    expect(options?.webPreferences?.preload).toBeUndefined()
    expect(toolWindowOptions({ url: 'https://example.com', frameName: 'orsus-tool-3' }, '#fff')).toBeUndefined()
    expect(toolWindowOptions({ url: 'about:blank', frameName: '' }, '#fff')).toBeUndefined()
    expect(toolWindowOptions({ url: 'about:blank', frameName: 'x-orsus-tool-3' }, '#fff')).toBeUndefined()
  })

  it('keeps the window on its document and hands web links to the system browser', () => {
    let open: (details: { url: string }) => { action: string } = () => ({ action: 'allow' })
    let navigate: (event: { preventDefault: () => void }, url: string) => void = () => undefined
    const webContents = {
      setWindowOpenHandler: (handler: typeof open) => { open = handler },
      on: (_name: 'will-navigate', handler: typeof navigate) => { navigate = handler },
    }
    const external = vi.fn()
    guardToolWindow({ webContents } as Partial<BrowserWindow> as BrowserWindow, external)
    expect(open({ url: 'https://example.com/' })).toEqual({ action: 'deny' })
    const event = { preventDefault: vi.fn() }
    navigate(event, 'file:///etc/hosts')
    expect(event.preventDefault).toHaveBeenCalled()
    expect(external.mock.calls).toEqual([['https://example.com/']])
  })
})
