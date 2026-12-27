// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BootPage } from '../src/boot-page.ts'

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function mount() {
  const el = document.createElement('div')
  document.body.append(el)
  return { el, page: new BootPage(el) }
}

describe('BootPage', () => {
  it('draws the loading skeleton before any plugin state arrives', () => {
    const { el } = mount()
    expect(el.firstElementChild?.getAttribute('data-orsus-boot')).toBe('')
    expect(el.textContent).toContain('ORSUS')
    expect(el.textContent).toContain('Starting Orsus: loading its parts…')
  })

  it('keeps loading while entries are active or loading', () => {
    const { el, page } = mount()
    page.setTotal(2)
    const spinner = el.querySelector<HTMLElement>('[data-orsus-boot-spinner]')
    expect(spinner?.style.getPropertyValue('--dsw-boot-arc')).toBe('72deg')
    page.setState('a', 'active')
    expect(spinner?.style.getPropertyValue('--dsw-boot-arc')).toBe('180deg')
    page.setState('b', 'loading')
    expect(el.querySelector('[data-orsus-boot-spinner]')).toBe(spinner)
    page.setState('b', 'active')
    expect(spinner?.style.getPropertyValue('--dsw-boot-arc')).toBe('288deg')
    expect(el.textContent).toContain('Starting Orsus: loading its parts…')
    expect(el.textContent).not.toContain('Orsus could not start')
  })

  it('lists failed entries', () => {
    const { el, page } = mount()
    page.setState('@moonweaveai/orsus-client-ui-layout', 'failed')
    page.setState('ok', 'active')
    page.setState('@moonweaveai/orsus-client-ui-tool', 'failed')
    expect(el.textContent).toContain('@moonweaveai/orsus-client-ui-layout')
    expect(el.textContent).toContain('@moonweaveai/orsus-client-ui-tool')
    expect(el.textContent).not.toContain('ok')
    expect(el.textContent).not.toContain('Starting Orsus: loading its parts…')
  })

  it('shows the complete sweep report', () => {
    const { el, page } = mount()
    const report = 'web boot: 1 entry did not activate\nx: pending (waiting for service: y)'
    page.fail(report)
    page.setState('a', 'active')
    expect(el.textContent).toContain(report)
    expect(el.textContent).not.toContain('Starting Orsus: loading its parts…')
  })

  it('speaks Chinese on a Chinese system and says so when starting takes long', () => {
    vi.useFakeTimers()
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-CN')
    const { el, page } = mount()
    expect(el.textContent).toContain('正在启动 Orsus')
    vi.advanceTimersByTime(10_000)
    expect(el.textContent).toContain('仍在启动')
    page.fail('x: failed')
    expect(el.textContent).toContain('Orsus 启动失败')
    page.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('follows a dark system before any theme arrives', () => {
    for (const sheet of ['base.css', 'boot-page.module.css']) {
      const css = readFileSync(resolve(import.meta.dirname, '../src', sheet), 'utf8')
      expect(css).toMatch(/@media \(prefers-color-scheme: dark\) \{\s+(:global\()?:root:not\(\[data-ds-theme-source\]\)/u)
    }
  })

  it('detaches on disposal', () => {
    const { el, page } = mount()
    page.dispose()
    expect(el.childNodes).toHaveLength(0)
  })
})
