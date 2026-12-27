// @vitest-environment jsdom
/** Contributed settings content carries the attributes the panel styles, in each state the styles name. */
import { act, cleanup, render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { useRef, type ReactNode } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { useContentMarks } from '@moonweaveai/orsus-client-ui-primitives'
import { SETTINGS_MARKS, SETTINGS_MARK_ATTRIBUTES } from '../src/client/settings-marks.ts'

afterEach(cleanup)

const settle = (): Promise<void> => act(() => new Promise<void>((resolve) => { setTimeout(resolve) }))

function Panel({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useContentMarks(ref, SETTINGS_MARKS, SETTINGS_MARK_ATTRIBUTES)
  return <div ref={ref}>{children}</div>
}

const marked = (root: ParentNode, attribute: string): string[] =>
  Array.from(root.querySelectorAll(`[${attribute}]`), element => element.getAttribute('data-testid') ?? element.tagName)

const content = (selected: boolean, switches: boolean) => (
  <Panel>
    <div data-testid="host">
      <div data-slot="settings.general.item">
        <div data-testid="switch-row"><span>label</span>{switches ? <button type="button" role="switch" aria-checked="false">on</button> : null}</div>
        <div data-testid="plain-row">plain</div>
      </div>
    </div>
    <section data-testid="agents">
      <div role="group" data-testid="choice"><button type="button" aria-pressed="false" data-selected={selected ? 'true' : undefined}>a</button></div>
      <div data-testid="lead-menu"><div data-setting-lead="">lead</div><div><button type="button" aria-haspopup="menu">m</button></div></div>
      <div data-testid="lead-only"><div data-setting-lead="">lead</div></div>
    </section>
    <div data-settings-memory-section="">
      <div><div data-testid="title"><h2>Memory</h2></div><div data-testid="actions">x</div></div>
      <dl><div data-testid="pair"><dt>a</dt><dd>b</dd></div><div data-testid="single"><dt>a</dt></div></dl>
    </div>
    <section data-testid="computer">
      <div data-testid="cu-row"><div data-testid="cu-cell"><select data-cu-default-source="" /></div></div>
      <div data-testid="shortcut-row"><div><div data-testid="shortcut-cell"><code data-cu-shortcut-value="">keys</code></div></div></div>
    </section>
    <ul><li><span data-testid="twin"><span>a</span><span>b</span></span><span data-testid="one"><span>a</span></span></li></ul>
  </Panel>
)

describe('settings panel marks', () => {
  it('marks each element the styles name and nothing else', async () => {
    const view = render(content(false, false))
    const root = view.container
    expect(marked(root, 'data-setting-item-host')).toEqual(['host'])
    expect(marked(root, 'data-setting-switch')).toEqual([])
    expect(marked(root, 'data-setting-choice')).toEqual([])
    expect(marked(root, 'data-setting-lead-menu')).toEqual(['lead-menu'])
    expect(marked(root, 'data-setting-title')).toEqual(['title'])
    expect(marked(root, 'data-setting-pair')).toEqual(['pair'])
    expect(marked(root, 'data-setting-cu-card')).toEqual(['computer'])
    expect(marked(root, 'data-setting-cu-row')).toContain('cu-row')
    expect(marked(root, 'data-setting-cu-cell')).toEqual(['cu-cell', 'shortcut-cell'])
    expect(marked(root, 'data-setting-twin')).toEqual(['twin'])
    view.rerender(content(true, true))
    await settle()
    expect(marked(root, 'data-setting-switch')).toEqual(['switch-row'])
    expect(marked(root, 'data-setting-choice')).toEqual(['choice'])
  })

  it('is what the stylesheet selects', () => {
    const css = readFileSync(join(import.meta.dirname, '../src/client/SettingsRoot.module.css'), 'utf8')
    for (const { attribute } of SETTINGS_MARKS) expect(css, attribute).toContain(`[${attribute}]`)
    expect(css).not.toContain(':has(')
  })
})
