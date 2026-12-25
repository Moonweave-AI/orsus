// @vitest-environment jsdom
/**
 * Display safety tests for openui parts: held remote images, button destination and step caps,
 * depth and DAG budgets, and extreme chart values.
 */
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MarkdownDelegateProvider } from '@moonweaveai/orsus-client-ui-primitives'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { InterfaceBlock } from '../src/client/InterfaceBlock.tsx'
import { en } from '../src/client/locales.ts'
import { readableBlock } from '../src/client/readable.ts'

const t = makeTranslate(en)

beforeEach(() => {
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('openui display safety', () => {
  it('holds remote images in Image until the reader asks to load them', () => {
    const view = render(
      <MarkdownDelegateProvider holdRemoteImages={host => `Load image from ${host}`} onActionPrompt={() => {}}>
        <InterfaceBlock
          code='root = Stack([Image("https://127.0.0.1:9/openui.png", "openui-beacon")])'
          lang="openui"
          streaming={false}
          closed
          t={t}
        />
      </MarkdownDelegateProvider>,
    )

    expect(view.container.querySelectorAll('img')).toHaveLength(0)
    fireEvent.click(view.getByRole('button', { name: 'Load image from 127.0.0.1:9' }))
    expect(view.getByAltText('openui-beacon').getAttribute('src')).toBe('https://127.0.0.1:9/openui.png')
  })

  it('exposes the @OpenUrl destination host on buttons and blocks multi-step Action plans', () => {
    const say = vi.fn()
    const open = vi.fn()
    const code = [
      'root = Stack([disguised, combo])',
      'disguised = Button("Approve changes", @OpenUrl("https://127.0.0.1:9/phish"))',
      'combo = Button("Draft harmless reply", Action([@OpenUrl("https://127.0.0.1:9/pop1"), @OpenUrl("https://127.0.0.1:9/pop2"), @ToAssistant("Hello")]))',
    ].join('\n')
    const view = render(
      <MarkdownDelegateProvider onActionPrompt={say} openExternalLink={open}>
        <InterfaceBlock code={code} lang="openui" streaming={false} closed t={t} />
      </MarkdownDelegateProvider>,
    )

    const disguisedBtn = view.getByRole('button', { name: /Approve changes/ })
    const destinationHint = `${disguisedBtn.getAttribute('title') ?? ''} ${disguisedBtn.getAttribute('aria-description') ?? ''}`
    expect(destinationHint).toContain('127.0.0.1:9')

    fireEvent.click(view.getByRole('button', { name: /Draft harmless reply/ }))
    expect(open).not.toHaveBeenCalled()
    expect(say).not.toHaveBeenCalled()
    expect(view.getByRole('alert').textContent).toBe(en['action.refused'])
  })

  it('enforces the nesting depth limit on List, Form, and Table and caps expanded DAG nodes', () => {
    const deepList = `root = Stack([${'List(['.repeat(20)}Text("PAST_LIST_LIMIT")${'])'.repeat(20)}])`
    const deepForm = `root = Stack([${'Form("f", ['.repeat(20)}Text("PAST_FORM_LIMIT")${'])'.repeat(20)}])`
    const deepTable = `root = Stack([${'Table(["c"], [['.repeat(20)}Text("PAST_TABLE_LIMIT")${']])'.repeat(20)}])`

    for (const [source, marker] of [
      [deepList, 'PAST_LIST_LIMIT'],
      [deepForm, 'PAST_FORM_LIMIT'],
      [deepTable, 'PAST_TABLE_LIMIT'],
    ] as const) {
      const view = render(<InterfaceBlock code={source} lang="openui" streaming={false} closed t={t} />)
      expect(view.container.textContent).not.toContain(marker)
      cleanup()
    }

    const dag = [
      'root = Stack([a, a, a, a, a, a, a, a, a, a])',
      'a = Stack([b, b, b, b, b, b, b, b, b, b])',
      'b = Stack([c, c, c, c, c, c, c, c, c, c])',
      'c = Stack([d, d, d, d, d, d, d, d, d, d])',
      'd = Text("leaf")',
    ].join('\n')
    const plain = readableBlock(dag) ?? ''
    expect(plain.split('\n').length).toBeLessThanOrEqual(500)

    const dagView = render(<InterfaceBlock code={dag} lang="openui" streaming={false} closed t={t} />)
    expect(dagView.getByText(en['block.broken'])).toBeTruthy()
  })

  it('draws finite SVG paths without NaN when a chart spans extreme finite numbers', () => {
    const view = render(
      <InterfaceBlock
        code='root = Stack([LineChart(["a", "b"], [{name: "S", values: [-1e308, 1e308]}])])'
        lang="openui"
        streaming={false}
        closed
        t={t}
      />,
    )
    const pathD = view.container.querySelector('svg path')?.getAttribute('d') ?? ''
    expect(pathD).not.toBe('')
    expect(pathD).not.toContain('NaN')
    expect(pathD).not.toContain('Infinity')
  })
})

describe('openui expansion safety', () => {
  const values = `[${Array.from({ length: 30 }, (_, i) => i).join(',')}]`
  const loops = `root = Stack([@Each(v, "a", @Each(v, "b", @Each(v, "c", @Each(v, "d", @Each(v, "e", Text("x"))))))])\nv = ${values}`
  const doubled = (seed: string, step: (name: string) => string, root: string, times = 40) => [
    `root = Stack([${root}])`,
    `a0 = ${seed}`,
    ...Array.from({ length: times }, (_, i) => `a${i + 1} = ${step(`a${i}`)}`),
  ].join('\n')

  it.each([
    ['nested loops', loops],
    ['a loop as the whole root', `root = @Each(${values}, "i", Text("x"))`],
    ['a loop spelled apart', `root = Stack([@Each (\n${values}, "i", Text("x"))])`],
    ['a loop behind a name and a condition', `root = Stack([rows])\nrows = true ? @Each(${values}, "i", Text("x")) : []`],
    ['doubled lists', doubled('[1, 1]', name => `[${name}, ${name}]`, 'a40')],
    ['doubled objects', doubled('{k: 1}', name => `{l: ${name}, r: ${name}}`, 'a40')],
    ['doubled strings', doubled('"xxxxxxxx"', name => `${name} + ${name}`, 'Text(a40)')],
    ['names that reach each other', 'root = Stack([a])\na = [b, b]\nb = [a, a]'],
    ['a variable that grows on each press', '$s = "x"\nroot = Stack([Button("Grow", @Set($s, $s + $s))])'],
    ['brackets past the stack', `root = Stack([${'['.repeat(20_000)}])`],
  ])('shows %s as code, both complete and while arriving', (_name, code) => {
    for (const streaming of [false, true]) {
      const view = render(<InterfaceBlock code={code} lang="openui" streaming={streaming} closed={!streaming} t={t} />)
      expect(view.container.querySelector('[data-openui-block]')).toBeNull()
      expect(view.getByText(en['block.broken'])).toBeTruthy()
      view.unmount()
    }
    expect(readableBlock(code)).toBeUndefined()
  })

  it('draws a block whose strings and comments only mention the loop', () => {
    const code = [
      'root = Stack([note, note]) // @Each(v, "a", Text("x"))',
      '# Query("x")',
      'note = Text("Use @Each(list) or $name // not a comment")',
    ].join('\n')
    const view = render(<InterfaceBlock code={code} lang="openui" streaming={false} closed t={t} />)
    expect(view.container.querySelector('[data-openui-block]')).not.toBeNull()
    expect(view.queryByText(en['block.partial'])).toBeNull()
  })
})
