// @vitest-environment jsdom
/** Unit coverage for the v6 shared primitives and the Skeleton, EmptyState and Avatar updates. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  Avatar, Card, EmptyState, FilterChips, ListRow, PageFrame, PageHeader, SearchField, Select, Skeleton,
  SkeletonRows, SKELETON_DELAY_MS, StatTile, Tabs, TreeRow, useTreeKeys,
} from '../src/index.ts'

// jsdom has no CSS.escape, which react-aria's selection and popover code calls.
if (typeof CSS === 'undefined') vi.stubGlobal('CSS', { escape: (value: string) => value })

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('PageHeader', () => {
  it('renders the title as the page heading with optional slots', () => {
    const { container, rerender } = render(<PageHeader title="Inbox" />)
    expect(screen.getByRole('heading', { level: 1, name: 'Inbox' })).toBeTruthy()
    expect(container.querySelector('header')?.children).toHaveLength(1)
    rerender(
      <PageHeader title="Inbox" subtitle="3 open" breadcrumb={<nav>Home</nav>} actions={<button type="button">New</button>} tabs={<div>tabs</div>} />,
    )
    for (const text of ['3 open', 'Home', 'New', 'tabs']) expect(screen.getByText(text)).toBeTruthy()
  })

  it('is what PageFrame renders as its header', () => {
    render(<PageFrame title="Work" actions={<span>act</span>}>body</PageFrame>)
    expect(screen.getByRole('heading', { level: 1, name: 'Work' }).closest('header')).not.toBeNull()
  })
})

describe('Tabs', () => {
  const tabs = [
    { id: 'a', label: 'Alpha', count: 3, icon: <i data-testid="ico" />, panel: <p>Panel A</p> },
    { id: 'b', label: 'Beta', panel: <p>Panel B</p> },
    { id: 'c', label: 'Gamma', disabled: true },
  ]

  function Harness({ onChange }: { onChange?: (id: string) => void }) {
    const [value, setValue] = useState('a')
    return <Tabs tabs={tabs} value={value} ariaLabel="Sections" onChange={(id) => { setValue(id); onChange?.(id) }} />
  }

  it('selects by click and arrow keys, shows only the selected panel, and skips disabled tabs', () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    const list = screen.getByRole('tablist', { name: 'Sections' })
    expect(within(list).getAllByRole('tab')).toHaveLength(3)
    expect(screen.getByRole('tab', { name: /Alpha/ }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('Panel A')).toBeTruthy()
    expect(screen.queryByText('Panel B')).toBeNull()
    expect(screen.getByTestId('ico')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Beta' }))
    expect(onChange).toHaveBeenLastCalledWith('b')
    expect(screen.getByText('Panel B')).toBeTruthy()
    screen.getByRole('tab', { name: 'Beta' }).focus()
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Beta' }), { key: 'ArrowRight' })
    expect(screen.getByRole('tab', { name: /^Alpha/ }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Gamma' }).getAttribute('aria-disabled')).toBe('true')
  })
})

describe('FilterChips', () => {
  const options = [
    { id: 'all', label: 'All', count: 9 },
    { id: 'mine', label: 'Mine', icon: <i data-testid="chip-ico" /> },
    { id: 'off', label: 'Off', disabled: true },
  ]

  it('toggles a single selection and clears it by pressing the selected chip', () => {
    const onChange = vi.fn()
    const { rerender } = render(<FilterChips options={options} value={['all']} onChange={onChange} ariaLabel="Filter" />)
    expect(screen.getByRole('radiogroup', { name: 'Filter' })).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: 'Mine' }))
    expect(onChange).toHaveBeenLastCalledWith(['mine'])
    fireEvent.click(screen.getByRole('radio', { name: /^All/ }))
    expect(onChange).toHaveBeenLastCalledWith([])
    expect(screen.getByTestId('chip-ico')).toBeTruthy()
    rerender(<FilterChips options={options} value={['all']} onChange={onChange} ariaLabel="Filter" mode="multiple" />)
    fireEvent.click(screen.getByRole('button', { name: 'Mine' }))
    expect(onChange).toHaveBeenLastCalledWith(['all', 'mine'])
  })
})

describe('Select', () => {
  const options = [
    { id: 'one', label: 'One', icon: <i data-testid="sel-ico" /> },
    { id: 'two', label: 'Two' },
    { id: 'three', label: 'Three', disabled: true },
  ]

  it('shows the placeholder, opens a listbox, reports a chosen id, and marks the selection', () => {
    const onChange = vi.fn()
    const { rerender } = render(<Select options={options} value={null} onChange={onChange} ariaLabel="Pick" placeholder="Choose" />)
    const trigger = screen.getByRole('button', { name: /Pick/ })
    expect(trigger.textContent).toContain('Choose')
    fireEvent.click(trigger)
    const listbox = screen.getByRole('listbox')
    expect(within(listbox).getAllByRole('option')).toHaveLength(3)
    expect(screen.getByTestId('sel-ico')).toBeTruthy()
    fireEvent.click(within(listbox).getByRole('option', { name: 'Two' }))
    expect(onChange).toHaveBeenCalledWith('two')
    rerender(<Select options={options} value="one" onChange={onChange} ariaLabel="Pick" placeholder="Choose" />)
    expect(screen.getByRole('button', { name: /Pick/ }).textContent).toContain('One')
    fireEvent.click(screen.getByRole('button', { name: /Pick/ }))
    expect(within(screen.getByRole('listbox')).getByRole('option', { name: 'One' }).getAttribute('aria-selected')).toBe('true')
  })

  it('does not open while disabled', () => {
    render(<Select options={options} value={null} onChange={vi.fn()} ariaLabel="Pick" placeholder="Choose" disabled />)
    fireEvent.click(screen.getByRole('button', { name: /Pick/ }))
    expect(screen.queryByRole('listbox')).toBeNull()
  })
})

describe('SearchField', () => {
  function Harness({ onSubmit }: { onSubmit?: (v: string) => void }) {
    const [value, setValue] = useState('')
    return <SearchField value={value} onChange={setValue} onSubmit={onSubmit} ariaLabel="Search items" clearLabel="Clear" />
  }

  it('edits, submits with Enter, and clears with the clear button or Escape', () => {
    const onSubmit = vi.fn()
    render(<Harness onSubmit={onSubmit} />)
    const input: HTMLInputElement = screen.getByRole('searchbox', { name: 'Search items' })
    expect(input.placeholder).toBe('Search items')
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
    fireEvent.change(input, { target: { value: 'abc' } })
    expect(input.value).toBe('abc')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith('abc')
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(input.value).toBe('')
    fireEvent.change(input, { target: { value: 'x' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('')
  })

  it('uses an explicit placeholder', () => {
    render(<SearchField value="" onChange={vi.fn()} ariaLabel="Search" placeholder="Find" clearLabel="Clear" />)
    const field: HTMLInputElement = screen.getByRole('searchbox')
    expect(field.placeholder).toBe('Find')
  })
})

describe('StatTile', () => {
  it('shows label and value only when no delta or series is given', () => {
    const { container } = render(<StatTile label="Tasks" value="42" />)
    expect(screen.getByText('Tasks')).toBeTruthy()
    expect(screen.getByText('42')).toBeTruthy()
    expect(container.querySelector('svg')).toBeNull()
  })

  it('draws a sparkline only from two or more finite samples', () => {
    const none = render(<StatTile label="A" value="1" series={[5]} />)
    expect(none.container.querySelector('svg')).toBeNull()
    none.unmount()
    const bad = render(<StatTile label="A" value="1" series={[1, Number.NaN]} />)
    expect(bad.container.querySelector('svg')).toBeNull()
    bad.unmount()
    const flat = render(<StatTile label="A" value="1" series={[2, 2, 2]} />)
    expect(flat.container.querySelector('polyline')?.getAttribute('points')).toBe('0.0,14.0 48.0,14.0 96.0,14.0')
    flat.unmount()
    const real = render(<StatTile label="A" value="1" series={[0, 10]} />)
    expect(real.container.querySelector('polyline')?.getAttribute('points')).toBe('0.0,28.0 96.0,0.0')
  })

  it('renders the delta with its trend glyph and sentiment', () => {
    const { container } = render(<StatTile label="A" value="1" delta={{ text: '+12%', trend: 'up', sentiment: 'positive', ariaLabel: 'up 12 percent' }} />)
    const delta = container.querySelector('[data-sentiment]')!
    expect(delta.getAttribute('data-sentiment')).toBe('positive')
    expect(delta.getAttribute('aria-label')).toBe('up 12 percent')
    expect(delta.textContent).toContain('↑')
    cleanup()
    const neutral = render(<StatTile label="A" value="1" delta={{ text: '0%', trend: 'flat' }} />)
    expect(neutral.container.querySelector('[data-sentiment]')?.getAttribute('data-sentiment')).toBe('neutral')
  })
})

describe('Card', () => {
  it('renders children with an optional header and padding variants', () => {
    const { container, rerender } = render(<Card>body</Card>)
    expect(container.querySelector('h3')).toBeNull()
    expect(screen.getByText('body')).toBeTruthy()
    rerender(<Card as="section" title="Usage" actions={<button type="button">More</button>} padding="none">body</Card>)
    expect(screen.getByRole('heading', { level: 3, name: 'Usage' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'More' })).toBeTruthy()
    expect(container.querySelector('section')).not.toBeNull()
    rerender(<Card actions={<span>only</span>} padding="sm">body</Card>)
    expect(container.querySelector('h3')).toBeNull()
    expect(screen.getByText('only')).toBeTruthy()
  })
})

describe('ListRow', () => {
  it('renders a static row without a button', () => {
    const { container } = render(<ListRow title="Row" />)
    expect(container.querySelector('button')).toBeNull()
    expect(container.firstElementChild?.getAttribute('data-selected')).toBeNull()
  })

  it('leaves an unselected pressable row without aria-current', () => {
    render(<ListRow title="Row" onPress={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Row' }).getAttribute('aria-current')).toBeNull()
  })

  it('activates through its main button and keeps actions outside it', () => {
    const onPress = vi.fn()
    const onAction = vi.fn()
    render(
      <ListRow
        leading={<i />} title="Row" meta="meta" trailing="2m" selected density="lg" onPress={onPress}
        actions={<button type="button" onClick={onAction}>Archive</button>}
      />,
    )
    const main = screen.getByRole('button', { name: /Row/ })
    expect(main.getAttribute('aria-current')).toBe('true')
    expect(main.contains(screen.getByRole('button', { name: 'Archive' }))).toBe(false)
    fireEvent.click(main)
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    expect(onPress).toHaveBeenCalledOnce()
    expect(onAction).toHaveBeenCalledOnce()
  })
})

describe('Skeleton', () => {
  it('reserves its size but stays unpainted until the delay elapses', () => {
    vi.useFakeTimers()
    const { container } = render(<Skeleton width={40} height={8} />)
    const block = container.querySelector('span')!
    expect(block.style.width).toBe('40px')
    expect(block.className).toMatch(/pending/)
    act(() => { vi.advanceTimersByTime(SKELETON_DELAY_MS - 1) })
    expect(block.className).toMatch(/pending/)
    act(() => { vi.advanceTimersByTime(1) })
    expect(block.className).not.toMatch(/pending/)
  })

  it('paints immediately with a zero delay and cancels a pending timer on unmount', () => {
    vi.useFakeTimers()
    const now = render(<Skeleton delayMs={0} />)
    expect(now.container.querySelector('span')!.className).not.toMatch(/pending/)
    now.unmount()
    const later = render(<SkeletonRows rows={1} avatar label="Loading" />)
    expect(later.container.querySelectorAll('[class*="pending"]').length).toBeGreaterThan(0)
    later.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('EmptyState', () => {
  it('renders the unified icon, title, and action, preferring action over primary', () => {
    render(<EmptyState icon={<i data-testid="e-ico" />} title="Nothing yet" action={<button type="button">Create</button>} primary={<button type="button">Legacy</button>} />)
    expect(screen.getByTestId('e-ico')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Nothing yet' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Create' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Legacy' })).toBeNull()
  })
})

describe('EmptyState illustration', () => {
  it('sizes a compact illustration smaller than a full one', () => {
    const compact = render(<EmptyState illustration="tasks" title="None" compact />)
    const full = render(<EmptyState illustration="tasks" title="None" />)
    expect(compact.container.querySelector('svg')?.getAttribute('width')).toBe('104')
    expect(full.container.querySelector('svg')?.getAttribute('width')).toBe('144')
  })
})

describe('Avatar agent state', () => {
  it('draws agent state rings, names the state, and ignores state on humans', () => {
    const agent = render(<Avatar kind="agent" name="Ops" state="working" stateLabel="Working" />)
    const root = agent.container.firstElementChild!
    expect(root.getAttribute('data-state')).toBe('working')
    expect(root.getAttribute('aria-label')).toBe('Ops (Working)')
    agent.unmount()
    const plain = render(<Avatar kind="agent" name="Ops" />)
    expect(plain.container.firstElementChild?.getAttribute('aria-label')).toBe('Ops')
    plain.unmount()
    const human = render(<Avatar kind="human" name="Ada" state="blocked" stateLabel="Blocked" artwork={<svg />} />)
    expect(human.container.firstElementChild?.getAttribute('data-state')).toBeNull()
    expect(human.container.firstElementChild?.getAttribute('aria-label')).toBe('Ada')
    expect(human.container.querySelector('svg')).toBeNull()
  })

  it('renders geometric Bot face for agents when no artwork or src is provided', () => {
    const { container, rerender } = render(<Avatar kind="agent" name="Ops" state="idle" live />)
    expect(container.querySelector('[data-bot-live="true"]')).not.toBeNull()
    expect(container.textContent).not.toBe('OP')
    rerender(<Avatar kind="agent" name="Ops" state="idle" live={false} />)
    expect(container.querySelector('svg')).not.toBeNull()
    expect(container.textContent).not.toBe('OP')
  })

  it('renders supplied artwork in place of initials for agents', () => {
    const { container } = render(<Avatar kind="agent" name="Ops" state="idle" artwork={<svg data-testid="art" />} />)
    expect(screen.getByTestId('art')).toBeTruthy()
    expect(container.textContent).toBe('')
  })
})

describe('TreeRow and useTreeKeys', () => {
  function Tree({ onToggle }: { onToggle: (name: string) => void }) {
    const onKeyDown = useTreeKeys()
    const [open, setOpen] = useState(false)
    return (
      <div role="tree" onKeyDown={onKeyDown}>
        <TreeRow name="src" kind="branch" expanded={open} toggleLabel="toggle src" meta="2"
          onOpen={() => { onToggle('open') }} onToggle={() => { setOpen(value => !value); onToggle('toggle') }} />
        {open && <TreeRow name="main.ts" depth={1} onOpen={() => { onToggle('file') }} selected />}
        <TreeRow name="readme" kind="branch" onOpen={() => { onToggle('open-readme') }} />
        <TreeRow name="Zeta" label={<b>Zeta</b>} icon={<i />} title="tip" onOpen={() => { onToggle('zeta') }} />
      </div>
    )
  }

  it('renders rows with depth, state and tooltip, and separates chevron from row activation', () => {
    const calls: string[] = []
    render(<Tree onToggle={name => calls.push(name)} />)
    const rows = [...document.querySelectorAll<HTMLElement>('[data-tree-row]')]
    expect(rows.map(row => row.dataset['treeName'])).toEqual(['src', 'readme', 'Zeta'])
    expect(rows[0]!.getAttribute('aria-expanded')).toBe('false')
    expect(rows[2]!.title).toBe('tip')
    fireEvent.click(rows[0]!.querySelector('[data-tree-toggle]')!)
    expect(calls).toEqual(['toggle'])
    fireEvent.click(document.querySelector('[data-tree-name="src"]')!)
    expect(calls).toEqual(['toggle', 'open'])
    const leaf = document.querySelector<HTMLElement>('[data-tree-name="main.ts"]')!
    expect(leaf.dataset['treeDepth']).toBe('1')
    expect(leaf.getAttribute('aria-current')).toBe('true')
  })

  it('moves focus with arrows, folds with Left and Right, and matches typeahead', () => {
    render(<Tree onToggle={() => {}} />)
    const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-tree-row]')]
    rows()[0]!.focus()
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(rows()[0]!.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(rows()[1])
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(rows()[0])
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })
    expect(rows()[0]!.getAttribute('aria-expanded')).toBe('false')
    fireEvent.keyDown(document.activeElement!, { key: 'z' })
    expect(document.activeElement!.getAttribute('data-tree-name')).toBe('Zeta')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown', metaKey: true })
    fireEvent.keyDown(document.body, { key: 'ArrowDown' })
    fireEvent.keyDown(document.activeElement!, { key: 'Home' })
    expect(document.activeElement).toBe(rows()[0])
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000)
    fireEvent.keyDown(document.activeElement!, { key: 'r' })
    expect(document.activeElement!.getAttribute('data-tree-name')).toBe('readme')
    vi.restoreAllMocks()
  })
})
