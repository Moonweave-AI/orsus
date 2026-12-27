// @vitest-environment jsdom
/** The frame and its column carry the attributes their styles select, in every state of the content. */
import { afterEach, describe, expect, it } from 'vitest'
import { watchFrameMarks } from '../src/client/frame-marks.ts'

afterEach(() => { document.body.replaceChildren() })

const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve) })

function mount() {
  document.body.innerHTML = `
    <div id="frame">
      <main id="column">
        <div id="center"><nav></nav><div id="page" data-page-scroll=""></div></div>
        <div id="seat" data-page-panel-seat=""></div>
      </main>
      <div id="right"></div>
    </div>`
  const get = (id: string): HTMLElement => document.getElementById(id) as HTMLElement
  const dispose = watchFrameMarks(get('frame'), get('column'), get('center'))
  return { get, dispose }
}

const html = (markup: string): HTMLElement => {
  const holder = document.createElement('div')
  holder.innerHTML = markup
  return holder.firstElementChild as HTMLElement
}

describe('frame content marks', () => {
  it('follows page content that arrives, is re-attributed, and leaves', async () => {
    const { get } = mount()
    const frame = get('frame')
    const center = get('center')
    const marks = () => [
      center.hasAttribute('data-has-page-toggle'), frame.hasAttribute('data-has-page-toggle'),
      center.hasAttribute('data-hides-trail'), frame.hasAttribute('data-hides-bottom'),
      frame.hasAttribute('data-has-wrapping-bar'),
    ]
    expect(marks()).toEqual([false, false, false, false, false])
    get('page').append(html('<section><header data-page-bar-wraps=""><span data-page-panel-toggle=""></span></header><div data-shell-hide-trail="" data-shell-hide-bottom=""></div></section>'))
    await settle()
    expect(marks()).toEqual([true, true, true, true, true])
    get('page').querySelector('[data-shell-hide-trail]')?.removeAttribute('data-shell-hide-trail')
    await settle()
    expect(marks()).toEqual([true, true, false, true, true])
    get('page').replaceChildren(html('<p>next page</p>'))
    await settle()
    expect(marks()).toEqual([false, false, false, false, false])
  })

  it('marks right chrome whose leading seat is empty, also when only that seat changes', async () => {
    const { get } = mount()
    const frame = get('frame')
    get('right').append(html('<div data-sidebar-right-chrome=""><div data-sidebar-right-chrome-leading=""><div data-slot="sidebar.right.chrome.leading"></div></div></div>'))
    await settle()
    expect(frame.hasAttribute('data-bare-right-chrome')).toBe(true)
    const slot = frame.querySelector('[data-slot]') as HTMLElement
    slot.append('presence')
    await settle()
    expect(frame.hasAttribute('data-bare-right-chrome')).toBe(false)
    slot.replaceChildren()
    await settle()
    expect(frame.hasAttribute('data-bare-right-chrome')).toBe(true)
    get('right').replaceChildren()
    await settle()
    expect(frame.hasAttribute('data-bare-right-chrome')).toBe(false)
  })

  it('marks the column while the page panel is compact and stops after disposal', async () => {
    const { get, dispose } = mount()
    const column = get('column')
    const panel = html('<aside data-compact="false"></aside>')
    get('seat').append(panel)
    await settle()
    expect(column.hasAttribute('data-compact-panel')).toBe(false)
    panel.setAttribute('data-compact', 'true')
    await settle()
    expect(column.hasAttribute('data-compact-panel')).toBe(true)
    dispose()
    panel.remove()
    await settle()
    expect(column.hasAttribute('data-compact-panel')).toBe(true)
  })
})
