// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { Button, isAppleDevice, keyHint } from '../src/index.ts'

const on = (platform: string): void => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: platform })
}

afterEach(() => { cleanup(); delete document.documentElement.dataset.platform })

describe('keyHint', () => {
  it('keeps the macOS symbols on Apple devices', () => {
    for (const platform of ['MacIntel', 'iPhone', 'iPad']) {
      on(platform)
      expect(keyHint('⌘↵')).toBe('⌘↵')
    }
  })

  it('names the keys on Windows and Linux', () => {
    for (const platform of ['Win32', 'Linux x86_64']) {
      on(platform)
      expect(keyHint('⌘↵')).toBe('Ctrl+Enter')
      expect(keyHint('⌘⌥\\')).toBe('Ctrl+Alt+\\')
      expect(keyHint('⌘⇧K')).toBe('Ctrl+Shift+K')
    }
  })

  it('returns text without a modifier symbol unchanged', () => {
    on('Win32')
    for (const text of ['D', 'Esc', '↵', 'J / K · 1–9', 'Ctrl+S', '⌘']) expect(keyHint(text)).toBe(text)
  })

  it('follows the desktop shell before the browser name', () => {
    on('MacIntel')
    document.documentElement.dataset.platform = 'win32'
    expect(isAppleDevice()).toBe(false)
    render(<Button kbd="⌘↵">Send</Button>)
    expect(screen.getByRole('button').textContent).toBe('SendCtrl+Enter')
  })
})
