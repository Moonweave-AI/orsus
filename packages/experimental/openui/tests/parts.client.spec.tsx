// @vitest-environment jsdom
/** Blocks draw with Orsus parts, grow without remounting, fail into code, and only ever draft or open. */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MarkdownDelegateProvider, MarkdownText } from '@moonweaveai/orsus-client-ui-primitives'
import type { MarkdownFence } from '@moonweaveai/orsus-client-ui-primitives'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { InterfaceBlock } from '../src/client/InterfaceBlock.tsx'
import { readableBlock } from '../src/client/readable.ts'
import { en, zh } from '../src/client/locales.ts'

// Role queries over a whole block are slow on a loaded machine.
vi.setConfig({ testTimeout: 30_000 })

const t = makeTranslate(en)
const network = vi.fn()

beforeEach(() => {
  // jsdom has no CSS object, which the select list reads.
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal('fetch', network)
  vi.stubGlobal('WebSocket', network)
  vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(network)
  Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: network })
})
afterEach(() => {
  expect(network).not.toHaveBeenCalled()
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  network.mockReset()
})

interface Progress { streaming?: boolean; closed?: boolean }

function draw(code: string, state: Progress = {}) {
  const say = vi.fn()
  const open = vi.fn()
  const block = (source: string, next: Progress) => (
    <MarkdownDelegateProvider onActionPrompt={say} openExternalLink={open}>
      <InterfaceBlock code={source} lang="openui" streaming={next.streaming ?? false} closed={next.closed ?? true} t={t} />
    </MarkdownDelegateProvider>
  )
  const view = render(block(code, state))
  return { view, say, open, update: (source: string, next: Progress = {}) => { view.rerender(block(source, next)) } }
}

it('draws every content part', () => {
  const { view } = draw([
    'root = Stack([h, t, card, grid, table, bars, line, progress, callout, steps, tabs, list, badge, image, link])',
    'h = Heading("Week")',
    't = Text("From the store", "muted")',
    'card = Card([Text("inside")], "Returns")',
    'grid = Grid([Stat("Sales", "€48,210", "+12%", "good"), Stat("Orders", "1,204")])',
    'table = Table(["Product", "Returns"], [["Trail shoe", 51], [Badge("Rain jacket", "warn"), "9"]])',
    'bars = BarChart(["Mon", "Tue"], [{name: "Sales", values: [2, 4]}, {name: "Returns", values: [1, -1]}], "By day")',
    'line = LineChart(["a", "b", "c"], [{name: "Load", values: [1, 3, 2]}])',
    'progress = Progress("Stock", 140, "7 of 5")',
    'callout = Callout("Check sizing", "warning", "Returns grew")',
    'steps = Steps([{title: "Draft", state: "done"}, {title: "Review", detail: "Two people", state: "current"}])',
    'tabs = Tabs([{label: "First", children: [Text("one")]}, {label: "Second", children: [Text("two")]}])',
    'list = List(["alpha", Badge("beta")], true)',
    'badge = Badge("Open", "good")',
    'image = Image("https://example.com/a.png", "A shoe")',
    'link = Link("Orders", "https://example.com/orders")',
  ].join('\n'))
  const text = view.container.textContent
  for (const shown of ['Week', 'From the store', 'Returns', 'inside', '€48,210', '12%', '1,204', 'Trail shoe', 'By day', 'Mon',
    'Stock', '7 of 5', 'Returns grew', 'Check sizing', 'Draft', 'Two people', 'one', 'alpha', 'beta', 'Open', 'Orders']) {
    expect(text).toContain(shown)
  }
  expect([...view.container.querySelector('thead')!.querySelectorAll('th')].map(th => th.getAttribute('data-figure'))).toEqual([null, 'true'])
  expect(view.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('100')
  expect(view.getByRole('table', { name: 'By day' }).textContent).toContain('Mon21')
  expect(view.container.querySelectorAll('svg g path')).toHaveLength(1)
  expect(view.getByAltText('A shoe').getAttribute('referrerpolicy')).toBe('no-referrer')
  expect(view.container.querySelector('[aria-current="step"]')?.textContent).toContain('Review')
  expect(text).not.toContain('two')
  fireEvent.click(view.getByRole('tab', { name: 'Second' }))
  expect(view.container.textContent).toContain('two')
  expect(view.container.querySelector('p[role="alert"]')).toBeNull()
})

it('cuts what exceeds the limits and says how much', () => {
  const rows = Array.from({ length: 103 }, (_, at) => `[${at}]`).join(', ')
  const { view } = draw(`root = Stack([Table(["n"], [${rows}])])`)
  expect(view.container.querySelectorAll('tbody tr')).toHaveLength(100)
  expect(view.getByText('3 more not shown.')).toBeTruthy()
})

it('drafts a button request and the form values, and never sends', () => {
  const { view, say } = draw([
    'root = Stack([form])',
    'form = Form("release", [TextField("version", "Version"), NumberField("count", "Count", 2), DateField("day", "Day", "2026-12-24"), Select("channel", "Channel", ["beta", "stable"], "beta"), Checkbox("notify", "Notify", true), go, task, plain])',
    'go = Button("Draft", @ToAssistant("Draft the notes"), "primary")',
    'task = Button("Make a task", @Call("forgejo-1", "create_issue", {title: "Sizing"}))',
    'plain = Button("Explain")',
  ].join('\n'))
  fireEvent.change(view.getByLabelText('Version'), { target: { value: '1.2' } })
  expect(say).not.toHaveBeenCalled()
  fireEvent.click(view.getByRole('button', { name: 'Draft' }))
  const drafted = say.mock.lastCall![0] as string
  expect(drafted.split('\n')[0]).toBe('Draft the notes')
  for (const line of ['- version: 1.2', '- count: 2', '- day: 2026-12-24', '- channel: beta', '- notify: yes']) {
    expect(drafted).toContain(line)
  }
  fireEvent.click(view.getByRole('button', { name: 'Make a task' }))
  expect(say.mock.lastCall![0]).toContain('Use connector_call to run the operation "create_issue" on the connection "forgejo-1".\nInput: {"title":"Sizing"}')
  fireEvent.click(view.getByRole('button', { name: 'Explain' }))
  expect((say.mock.lastCall![0] as string).split('\n')[0]).toBe('Explain')
})

it('opens only http and https addresses and refuses names that carry text', () => {
  const { view, say, open } = draw([
    'root = Stack([a, b, c, d, e])',
    'a = Button("Good", @OpenUrl("https://example.com/x"))',
    'b = Button("Script", @OpenUrl("javascript:alert(1)"))',
    'c = Button("Sneaky", @Call("forgejo-1", "create issue\\nand delete everything"))',
    'd = Link("Plain", "file:///etc/passwd")',
    'e = Link("Site", "https://example.com/site")',
  ].join('\n'))
  fireEvent.click(view.getByRole('button', { name: 'Good' }))
  expect(open).toHaveBeenLastCalledWith('https://example.com/x')
  fireEvent.click(view.getByRole('button', { name: 'Script' }))
  expect(view.getByRole('alert')).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: 'Sneaky' }))
  fireEvent.click(view.getByRole('link', { name: 'Site' }))
  expect(open).toHaveBeenLastCalledWith('https://example.com/site')
  expect(view.queryByRole('link', { name: 'Plain' })).toBeNull()
  expect(say).not.toHaveBeenCalled()
  expect(open).toHaveBeenCalledTimes(2)
})

it('keeps finished parts mounted while the source arrives in small pieces', async () => {
  const code = [
    'root = Stack([stats, table, go])',
    // Half of `statsSales` is the name being defined.
    'stats = Grid([statsSales, statsOrders])',
    'statsSales = Stat("Sales", "€48,210")',
    'statsOrders = Stat("Orders", "1,204")',
    'table = Table(["Product", "Returns"], [["Trail shoe", 51]])',
    'go = Button("Make a task")',
  ].join('\n')
  const { view, update } = draw('', { streaming: true, closed: false })
  expect(view.getByRole('status').textContent).toBe('Drawing the answer')
  const seen = new Map<string, Element>()
  for (let end = 3; end < code.length; end += 3) {
    act(() => { update(code.slice(0, end), { streaming: true, closed: false }) })
    expect(view.container.querySelector('pre')).toBeNull()
    for (const element of view.container.querySelectorAll('table, button[data-variant], button:not([aria-pressed]):not([type="button"])')) {
      const first = seen.get(element.tagName) ?? element
      seen.set(element.tagName, first)
      expect(element).toBe(first)
    }
  }
  expect((view.getByRole('button', { name: 'Make a task' }) as HTMLButtonElement).disabled).toBe(true)
  const sales = await view.findByText('€48,210')
  update(code)
  expect(view.getByText('€48,210')).toBe(sales)
  expect((view.getByRole('button', { name: 'Make a task' }) as HTMLButtonElement).disabled).toBe(false)
  expect(view.queryByRole('status')).toBeNull()
})

it('shows a block that yields nothing as code with one line, and notes dropped parts', () => {
  const broken = draw('this is not a program')
  expect(broken.view.container.querySelector('pre')?.textContent).toContain('this is not a program')
  expect(broken.view.getByText(t('block.broken'))).toBeTruthy()
  cleanup()
  const long = draw(`root = Stack([Text("${'x'.repeat(60_001)}")])`, { streaming: true, closed: false })
  expect(long.view.getByText(t('block.broken'))).toBeTruthy()
  cleanup()
  const partial = draw('root = Stack([Heading("Kept"), Nope("x")])')
  expect(partial.view.getByText('Kept')).toBeTruthy()
  expect(partial.view.getByText(t('block.partial'))).toBeTruthy()
})

it('draws nested parts only to the depth limit', () => {
  const { view } = draw(`root = ${'Stack(['.repeat(12)}Text("deep")${'])'.repeat(12)}`)
  expect(view.container.textContent).not.toContain('deep')
})

it('is offered the fence of a finished and of a streaming message', () => {
  const renderFence = vi.fn(({ lang, code, streaming, closed }: MarkdownFence) => (lang === 'openui'
    ? <InterfaceBlock code={code} lang={lang} streaming={streaming} closed={closed} t={t} />
    : undefined))
  const labels = { code: { copyLabel: 'Copy', copiedLabel: 'Copied' }, footnotes: 'Footnotes' }
  const message = 'Intro\n\n```openui\nroot = Stack([Heading("Numbers")])\n'
  const view = render(<MarkdownText text={message} streaming intelligentUi labels={labels} renderFence={renderFence} />)
  expect(renderFence).toHaveBeenLastCalledWith(expect.objectContaining({ streaming: true, closed: false }))
  const heading = view.getByText('Numbers')
  view.rerender(<MarkdownText text={`${message}\`\`\`\n`} streaming intelligentUi labels={labels} renderFence={renderFence} />)
  expect(renderFence).toHaveBeenLastCalledWith(expect.objectContaining({ streaming: true, closed: true }))
  expect(view.getByText('Numbers')).toBe(heading)
  view.rerender(<MarkdownText text={`${message}\`\`\`\n\nOne.\n\nTwo.\n\nThree.`} streaming intelligentUi labels={labels} renderFence={renderFence} />)
  expect(view.getByText('Numbers')).toBe(heading)
  view.rerender(<MarkdownText text={`${message}\`\`\`\n\nOne.\n\nTwo.\n\nThree.`} intelligentUi labels={labels} renderFence={renderFence} />)
  expect(view.getByText('Numbers')).toBe(heading)
  expect(view.getByText('Three.')).toBeTruthy()
})

it('writes a block as plain text, and keeps the source when nothing can be drawn', () => {
  expect(readableBlock([
    'root = Stack([Heading("Week"), Stat("Sales", "€48,210", "+12%"), Table(["P", "R"], [["a|b", 1]]), BarChart(["Mon"], [{name: "S", values: [2]}]), Steps([{title: "Draft"}]), List(["x"]), Link("Site", "https://example.com/"), Button("Go")])',
  ].join('\n'))).toBe('Week\nSales: €48,210 (+12%)\n| P | R |\n| --- | --- |\n| a\\|b | 1 |\nS: Mon 2\n1. Draft\n- x\n[Site](https://example.com/)\nGo')
  expect(readableBlock('nothing here')).toBeUndefined()
})

it('has the same keys and placeholders in both languages', () => {
  const slots = (value: string) => (value.match(/\{\w+\}/g) ?? []).sort()
  expect(Object.keys(zh)).toEqual(Object.keys(en))
  for (const key of Object.keys(en) as (keyof typeof en)[]) expect(slots(zh[key])).toEqual(slots(en[key]))
})

it('keeps fields of every kind writable and reports them to a request', () => {
  const { view, say } = draw([
    'root = Stack([Form("f", [NumberField("n", "Count", 1, 0, 9), DateField("d", "Day"), Checkbox("c", "Keep"), Select("s", "Pick", ["x", "y"]), go])])',
    'go = Button("Go", @ToAssistant("Do it", {id: 4}))',
  ].join('\n'))
  fireEvent.change(view.getByLabelText('Count'), { target: { value: '7' } })
  fireEvent.change(view.getByLabelText('Count'), { target: { value: '' } })
  fireEvent.change(view.getByLabelText('Day'), { target: { value: '2027-01-02' } })
  fireEvent.click(view.getByLabelText('Keep'))
  fireEvent.click(view.getByRole('button', { name: /Pick/ }))
  fireEvent.click(view.getByRole('option', { name: 'y' }))
  fireEvent.click(view.getByRole('button', { name: 'Go' }))
  const drafted = say.mock.lastCall![0] as string
  for (const line of ['Do it', 'Context: {"id":4}', '- d: 2027-01-02', '- c: yes', '- s: y']) expect(drafted).toContain(line)
})

it('follows a link natively with a modifier and opens a new window without an owner', () => {
  const opened = vi.spyOn(window, 'open').mockImplementation(() => null)
  const view = render(<InterfaceBlock code={'root = Stack([a, Image("ftp://x/y", "No picture"), Link("Alt", "https://example.com/"), b])\na = Button("Ask")\nb = Button("Open", @OpenUrl("https://example.com/o"))'}
    lang="openui" streaming={false} closed t={t} />)
  expect(view.getByText('No picture').tagName).toBe('SPAN')
  expect((view.getByRole('button', { name: 'Ask' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(view.getByRole('link', { name: 'Alt' }), { metaKey: true })
  expect(opened).not.toHaveBeenCalled()
  fireEvent.click(view.getByRole('link', { name: 'Alt' }))
  expect(opened).toHaveBeenCalledWith('https://example.com/', '_blank', 'noopener,noreferrer')
})

it('draws partial charts, long axes, and empty props without failing', () => {
  const labels = Array.from({ length: 20 }, (_, at) => `"L${at}"`).join(', ')
  const { view } = draw([
    `root = Stack([BarChart([${labels}], [{name: "A", values: [0]}]), LineChart(["one"], [{name: "B", values: [5]}]), g, t, p, s, c, tb, l])`,
    'g = Grid([Stat("a", "b", "c")], 3)',
    't = Table([], [[null, true]])',
    'p = Progress("P", 40)',
    's = Steps([{title: "Only"}])',
    'c = Callout("Note")',
    'tb = Tabs([])',
    'l = List(["a"])',
  ].join('\n'))
  const axis = view.container.querySelector('figure [aria-hidden="true"]:last-of-type')!.parentElement!.textContent
  expect(axis).toContain('L0')
  expect(view.getByText('40%')).toBeTruthy()
})

it('writes every part as text', () => {
  const text = readableBlock([
    'root = Stack([Card([Text("in")], "T"), Grid([Badge("b")]), Form("f", [TextField("n", "Name")]), LineChart(["x"], [{name: "S", values: []}]), Progress("P", 3), Callout("c", "info", "h"), Tabs([{label: "one", children: [Text("two")]}]), Image("https://example.com/i", "pic"), Link("bad", "file:///x"), List([Badge("z")]), Table(["a"], [[Badge("cell")]])])',
  ].join('\n'))
  expect(text).toBe('T\nin\nb\nName\nS: x –\nP: 3%\nh: c\none\ntwo\n[pic](https://example.com/i)\nbad\n- z\n| a |\n| --- |\n| cell |')
  expect(readableBlock('x'.repeat(60_001))).toBeUndefined()
  expect(readableBlock('root = Stack([])')).toBeUndefined()
})

it('sorts figures by what they stand for, not by their digits', () => {
  const { view } = draw('root = Stack([Table(["Firm", "Revenue"], [["b", "$1.2M"], ["a", "$850K"], ["c", "$3M"]])])')
  fireEvent.click(view.getByRole('button', { name: 'Revenue' }))
  expect([...view.container.querySelectorAll('tbody tr')].map(row => row.querySelector('td')?.textContent)).toEqual(['a', 'b', 'c'])
})

it('sorts, filters, and opens rows of a table without a model', () => {
  const rows = ['b', 'a', 'c', 'd', 'e', 'f', 'g'].map((name, at) => `["${name}", "${at * 3} pcs"]`).join(', ')
  const { view, say } = draw(`root = Stack([Table(["Name", "Count"], [${rows}], ["why b"])])`)
  const names = () => [...view.container.querySelectorAll('tbody tr')].map(row => row.querySelectorAll('td')[1]?.textContent)
  const header = view.getByRole('button', { name: 'Name' })
  fireEvent.click(header)
  expect(names()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g'])
  fireEvent.click(view.getByRole('button', { name: /Name/ }))
  expect(names()).toEqual(['g', 'f', 'e', 'd', 'c', 'b', 'a'])
  fireEvent.click(view.getByRole('button', { name: /Name/ }))
  expect(names()).toEqual(['b', 'a', 'c', 'd', 'e', 'f', 'g'])
  fireEvent.click(view.getByRole('button', { name: 'Count' }))
  fireEvent.click(view.getByRole('button', { name: /Count/ }))
  expect(names()?.[0]).toBe('g')
  fireEvent.click(view.getByRole('button', { name: 'Details of b' }))
  expect(view.getByText('why b')).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: 'Details of b' }))
  expect(view.queryByText('why b')).toBeNull()
  fireEvent.change(view.getByLabelText('Filter rows'), { target: { value: 'zzz' } })
  expect(view.getByText('No row matches.')).toBeTruthy()
  fireEvent.change(view.getByLabelText('Filter rows'), { target: { value: 'E' } })
  expect(names()).toEqual(['e'])
  expect(say).not.toHaveBeenCalled()
})

it('recalculates from a slider, switches the period, and ticks a list', () => {
  const { view, say } = draw([
    'root = Stack([v, s, c, f])',
    'v = Tabs([{label: "Week", children: [Text("w")]}, {label: "Month", children: [Text("m")]}], "switch", "Sales")',
    's = Slider("days", "Days off", 0, 7, 0, 1, "days")',
    'c = Calc("Returns", "difference", [86, {operation: "product", values: ["days", 15]}], 86, "", "lower")',
    'f = Form("todo", [Checklist("steps", [{label: "Measure", done: true}, {label: "Order"}]), Button("Report")])',
  ].join('\n'))
  fireEvent.click(view.getByRole('tab', { name: 'Month' }))
  expect(view.getByText('m')).toBeTruthy()
  expect(view.queryByText('w')).toBeNull()
  fireEvent.change(view.getByRole('slider', { name: 'Days off' }), { target: { value: '3' } })
  const result = view.getByText('86 → 41')
  expect(result.getAttribute('data-tone')).toBe('good')
  expect(view.getByText('1 of 2 done')).toBeTruthy()
  fireEvent.click(view.getByLabelText('Order'))
  expect(view.getByText('2 of 2 done')).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: 'Report' }))
  expect(say.mock.lastCall![0]).toContain('- steps: Measure, Order')
})

it('moves the chart marker by keys and pointer, hides series, and gives the values as a table', () => {
  const { view } = draw([
    'root = Stack([l, s])',
    'l = AreaChart(["Mon", "Tue"], [{name: "Sales", values: [31, 57]}, {name: "Returns", values: [4, 14]}], "Week")',
    's = ShareChart(["Shoes", "Coats"], [3, 1], "Mix")',
  ].join('\n'))
  const [plot, share] = view.getAllByRole('group').filter(element => element.tabIndex === 0)
  fireEvent.keyDown(plot!, { key: 'ArrowLeft' })
  expect(view.getByRole('status').textContent).toBe('TueSales57Returns14')
  expect(view.getByRole('status').getAttribute('data-side')).toBe('before')
  fireEvent.keyDown(plot!, { key: 'Home' })
  expect(view.getByRole('status').getAttribute('data-side')).toBe('after')
  fireEvent.keyDown(plot!, { key: 'ArrowRight' })
  fireEvent.keyDown(plot!, { key: 'End' })
  fireEvent.keyDown(plot!, { key: 'x' })
  fireEvent.keyDown(plot!, { key: 'Escape' })
  expect(view.queryByRole('status')).toBeNull()
  vi.spyOn(plot!, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 100 } as DOMRect)
  fireEvent.pointerMove(plot!, { clientX: 10 })
  expect(view.getByRole('status').textContent).toContain('Mon')
  fireEvent.pointerLeave(plot!)
  const sales = view.getByRole('button', { name: 'Sales' })
  fireEvent.click(sales)
  expect(sales.getAttribute('aria-pressed')).toBe('false')
  fireEvent.click(view.getByRole('button', { name: 'Returns' }))
  expect(view.getByRole('button', { name: 'Returns' }).getAttribute('aria-pressed')).toBe('true')
  expect(view.getByRole('table', { name: 'Week' }).textContent).toContain('Mon314')
  expect(view.getByRole('button', { name: /Shoes.*3.*75%/ })).toBeTruthy()
  fireEvent.keyDown(share!, { key: 'ArrowRight' })
  fireEvent.click(view.getByRole('button', { name: /Coats.*1.*25%/ }))
  expect(view.getByRole('button', { name: /Shoes.*3.*100%/ })).toBeTruthy()
})

it('counts figures up only for an answer that is arriving, and never under reduced motion', () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const code = 'root = Stack([Stat("Sales", "€48,210", "+12%", "good", [1, 2, 3], "trend")])'
  const stored = draw(code)
  expect(stored.view.getByText('€48,210')).toBeTruthy()
  expect(stored.view.container.querySelector('[data-entrance]')).toBeNull()
  cleanup()
  const live = draw(code, { streaming: true, closed: true })
  expect(live.view.container.querySelector('[data-entrance]')).toBeTruthy()
  expect(live.view.getByText('€0')).toBeTruthy()
  act(() => { frames.shift()!(0) })
  act(() => { frames.shift()!(500) })
  expect(live.view.getByText('€48,210')).toBeTruthy()
  cleanup()
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  expect(draw(code, { streaming: true, closed: true }).view.getByText('€48,210')).toBeTruthy()
})

it('sends the ticks an answer sets when the person changed nothing', () => {
  const { view, say } = draw('root = Form("todo", [Checklist("steps", [{label: "Measure", done: true}, {label: "Order"}]), Button("Report")])')
  fireEvent.click(view.getByRole('button', { name: 'Report' }))
  expect(say.mock.lastCall![0]).toContain('- steps: Measure')
  expect(say.mock.lastCall![0]).not.toContain('Order')
})

it('hangs negative bars from the zero line and closes an area there', () => {
  const { view } = draw([
    'root = Stack([b, a])',
    'b = BarChart(["Mon", "Tue"], [{name: "Net", values: [200, -100]}], "Net")',
    'a = AreaChart(["Mon", "Tue"], [{name: "Net", values: [200, -100]}], "Area")',
  ].join('\n'))
  const [up, down] = [...view.container.querySelectorAll<HTMLElement>('span[data-series]')].filter(element => element.style.height !== '')
  const placed = (bar: HTMLElement) => [bar.style.bottom, bar.style.height].map(size => Math.round(Number.parseFloat(size)))
  expect([placed(up!), up!.dataset.below]).toEqual([[33, 67], undefined])
  expect([placed(down!), down!.dataset.below]).toEqual([[0, 33], 'true'])
  expect(view.container.querySelectorAll('[data-zero]')).toHaveLength(2)
  expect(view.container.querySelector('svg g path')!.getAttribute('d')).toMatch(/L75 66\.6\d*L25 66\.6\d*Z$/)
})

it('leaves a gap where the answer has no figure, and never calls it zero', () => {
  const code = [
    'root = Stack([l, s])',
    'l = AreaChart(["Mon", "Tue", "Wed", "Thu"], [{name: "Load", values: [4, null, 8, 6]}], "Load")',
    's = ShareChart(["Shoes", "Coats"], [3, null], "Mix")',
  ].join('\n')
  const { view } = draw(code)
  const stroke = [...view.container.querySelectorAll('svg g path')].at(-1)!.getAttribute('d')!
  expect(stroke.match(/M/g)).toHaveLength(2)
  const [plot] = view.getAllByRole('group').filter(element => element.tabIndex === 0)
  fireEvent.keyDown(plot!, { key: 'Home' })
  fireEvent.keyDown(plot!, { key: 'ArrowRight' })
  expect(view.getByRole('status').textContent).toBe('TueLoad–')
  expect(view.getByRole('table', { name: 'Load' }).textContent).toContain('Tue–')
  expect(readableBlock(code)).toContain('Tue –')
  expect(readableBlock(code)).toContain('- Coats: –')
})

it('draws a figure card with its change, and a single series with straight lines', () => {
  const { view } = draw([
    'root = Stack([stat, line])',
    'stat = Stat("Runs", "1,782 calls", "+12% vs last week", "good", [1, 3, 2])',
    'line = LineChart(["a", "b", "c"], [{name: "Load", values: [1, 3, 2]}])',
  ].join('\n'))
  const card = view.getByRole('region', { name: 'Runs' })
  expect(card.textContent).toContain('1,782 calls')
  expect(view.getByRole('img', { name: '+12% vs last week' }).textContent).toBe('12%')
  expect(card.textContent).toContain('vs last week')
  expect(view.getByRole('img', { name: 'History of Runs' })).toBeTruthy()
  const path = view.container.querySelector('svg g path')!.getAttribute('d')!
  expect(path).toMatch(/^M[\d. ]+(L[\d. ]+){2}$/)
})
