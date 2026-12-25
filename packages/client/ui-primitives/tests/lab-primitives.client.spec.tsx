// @vitest-environment jsdom
/** The lab primitives keep the design lab's data attributes, roles and accessible names. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Button, EmptyState, ErrorState, IconButton, IconPlusOutlineRegular, PageHeader, Skeleton, SkeletonRows, Tabs, kit } from '../src/index.ts'

afterEach(() => { cleanup(); vi.useRealTimers() })

describe('Button and IconButton', () => {
  it('renders variant, size, leading icon and shortcut hint', () => {
    render(<Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={16} />} kbd="⌘K">Create</Button>)
    const button = screen.getByRole('button', { name: /Create/ })
    expect(button.className).toMatch(/primary/)
    expect(button.className).toMatch(/sm/)
    expect(button.querySelector('svg')).not.toBeNull()
    // The test browser is not an Apple device, so the hint names the Control key.
    expect(button.textContent).toContain('Ctrl+K')
  })

  it('defaults to a ghost medium button without icon or hint', () => {
    render(<Button>Plain</Button>)
    const button = screen.getByRole('button', { name: 'Plain' })
    expect(button.className).toMatch(/ghost/)
    expect(button.querySelector('svg')).toBeNull()
  })

  it('supports xs size with a 14px icon', () => {
    render(<Button size="xs" icon={<IconPlusOutlineRegular size={14} />}>Tiny</Button>)
    const button = screen.getByRole('button', { name: 'Tiny' })
    expect(button.className).toMatch(/xs/)
    expect(button.querySelector('svg')?.getAttribute('width')).toBe('14')
  })

  it('swaps the icon for a spinner while loading and disables the button', () => {
    const { rerender } = render(<Button loading icon={<IconPlusOutlineRegular size={16} />}>Save</Button>)
    const loadingButton = screen.getByRole<HTMLButtonElement>('button')
    expect(loadingButton.disabled).toBe(true)
    expect(loadingButton.querySelector('svg')).toBeNull()
    expect(loadingButton.querySelector('[aria-hidden="true"]')).not.toBeNull()
    rerender(<Button disabled>Save</Button>)
    expect(screen.getByRole<HTMLButtonElement>('button').disabled).toBe(true)
  })

  it('names an icon button by its label, reports toggle state and activates', () => {
    const onClick = vi.fn()
    render(<IconButton icon={IconPlusOutlineRegular} label="Add" size="xs" pressed kbd="C" onClick={onClick} aria-expanded />)
    const button = screen.getByRole('button', { name: /Add/ })
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.getAttribute('data-size')).toBe('xs')
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('omits the shortcut from a plain icon button', () => {
    render(<IconButton icon={IconPlusOutlineRegular} label="Plain" disabled />)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Plain' }).disabled).toBe(true)
  })
})

describe('lab Badge, Count and Chip', () => {
  it('renders a toned badge with a status dot and an untoned neutral dot', () => {
    const { container } = render(<><kit.Badge v="success" dot="success">Ok</kit.Badge><kit.Badge dot="neutral">Idle</kit.Badge><kit.Badge>Plain</kit.Badge></>)
    const badges = container.querySelectorAll('span[data-v], span:not([data-v])')
    expect(screen.getByText('Ok').closest('span')?.getAttribute('data-v')).toBe('success')
    expect(screen.getByText('Idle').querySelector('span')?.hasAttribute('data-v')).toBe(false)
    expect(screen.getByText('Plain').querySelector('span')).toBeNull()
    expect(badges.length).toBeGreaterThan(0)
  })

  it('renders counts in the accent and quiet forms', () => {
    render(<><kit.Count n={8} /><kit.Count n={3} quiet /></>)
    expect(screen.getByText('8').hasAttribute('data-v')).toBe(false)
    expect(screen.getByText('3').getAttribute('data-v')).toBe('quiet')
  })

  it('toggles a chip, shows its icon and removes it without activating', () => {
    const onClick = vi.fn()
    const onRemove = vi.fn()
    render(<kit.Chip on icon={IconPlusOutlineRegular} onX onClick={onClick} onRemove={onRemove} label="Mine" removeLabel="Remove Mine">Mine</kit.Chip>)
    const chip = screen.getByRole('button', { name: 'Mine' })
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Remove Mine' }))
    expect(onRemove).toHaveBeenCalledOnce()
    expect(onClick).not.toHaveBeenCalled()
    fireEvent.click(chip)
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('removes without a handler and draws the add chip as a non-toggle', () => {
    render(<><kit.Chip onX onClick={() => {}}>A</kit.Chip><kit.Chip add onClick={() => {}}>New</kit.Chip><kit.Chip>Static</kit.Chip></>)
    fireEvent.click(screen.getAllByRole('button', { name: '' })[0] as HTMLElement)
    expect(screen.getByRole('button', { name: 'New' }).hasAttribute('aria-pressed')).toBe(false)
    expect(screen.getByRole('button', { name: 'New' }).getAttribute('data-v')).toBe('add')
    expect(screen.getByRole('button', { name: 'Static' }).hasAttribute('aria-pressed')).toBe(false)
    expect(screen.getByRole('button', { name: 'A' }).getAttribute('aria-pressed')).toBe('false')
  })
})

describe('lab Tabs and Segmented', () => {
  it('selects a tab by id, shows counts, and skips disabled tabs', () => {
    const onChange = vi.fn()
    render(<Tabs ariaLabel="Views" value="a" onChange={onChange} tabs={[{ id: 'a', label: 'All', count: 4 }, { id: 'b', label: 'Mine' }, { id: 'c', label: 'Closed', disabled: true }]} />)
    expect(screen.getByRole('tab', { name: /All/ }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('4')).not.toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Closed' }))
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('tab', { name: 'Mine' }))
    expect(onChange).toHaveBeenCalledWith('b')
  })

  it('reports the pressed option, labels the group and keeps text for icon-less items', () => {
    const onChange = vi.fn()
    render(<kit.Segmented aria-label="View" collapse value="x" onChange={onChange}
      items={[{ id: 'x', label: 'List', icon: IconPlusOutlineRegular }, { id: 'y', label: 'Board' }]} />)
    expect(screen.getByRole('group', { name: 'View' })).not.toBeNull()
    expect(screen.getByRole('button', { name: 'List' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'List' }).querySelector('svg')).not.toBeNull()
    expect(screen.getByText('Board').getAttribute('data-keep')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    expect(onChange).toHaveBeenCalledWith('y')
  })

  it('renders a segmented control without a change handler', () => {
    render(<kit.Segmented value="x" items={[{ id: 'x', label: 'One' }]} />)
    fireEvent.click(screen.getByRole('button', { name: 'One' }))
    expect(screen.getByRole('button', { name: 'One' })).not.toBeNull()
  })
})

describe('lab Field', () => {
  it('labels the control and describes it with the hint', () => {
    render(<kit.Field label="Name" hint="Shown to members"><input /></kit.Field>)
    const input = screen.getByLabelText('Name')
    expect(document.getElementById(input.getAttribute('aria-describedby') as string)?.textContent).toBe('Shown to members')
    expect(input.hasAttribute('aria-invalid')).toBe(false)
  })

  it('replaces the hint with an error and marks the control invalid', () => {
    render(<kit.Field label="Name" hint="Hint" error="Required"><input /></kit.Field>)
    const input = screen.getByLabelText('Name')
    expect(document.getElementById(input.getAttribute('aria-describedby') as string)?.textContent).toBe('Required')
    expect(input.getAttribute('aria-invalid')).toBe('true')
  })

  it('renders no note without a hint or an error', () => {
    render(<kit.Field label="Name"><input /></kit.Field>)
    expect(screen.getByLabelText('Name').hasAttribute('aria-describedby')).toBe(false)
  })
})

describe('lab Skeleton and SkeletonRows', () => {
  it('stays unpainted until its delay elapses, then paints', () => {
    vi.useFakeTimers()
    const { container } = render(<Skeleton width={40} height={8} radius={4} />)
    const block = container.firstElementChild as HTMLElement
    expect(block.className).toMatch(/pending/)
    act(() => { vi.advanceTimersByTime(300) })
    expect(block.className).not.toMatch(/pending/)
  })

  it('paints at once with a zero delay and cancels a pending paint on unmount', () => {
    vi.useFakeTimers()
    const { container, unmount } = render(<Skeleton delayMs={0} />)
    expect((container.firstElementChild as HTMLElement).className).not.toMatch(/pending/)
    unmount()
    const pending = render(<Skeleton />)
    pending.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('renders labelled loading rows with a shared delay', () => {
    render(<SkeletonRows rows={2} avatar delayMs={0} label="Loading" />)
    const region = screen.getByRole('status', { name: 'Loading' })
    expect(region.getAttribute('aria-busy')).toBe('true')
    expect(region.children).toHaveLength(2)
  })

  it('renders default loading rows', () => {
    render(<SkeletonRows label="Loading" />)
    expect(screen.getByRole('status').children).toHaveLength(4)
  })
})

describe('lab EmptyState, ErrorState and PageHeader', () => {
  it('renders an empty state with its action', () => {
    render(<EmptyState icon={<IconPlusOutlineRegular size={20} />} title="Nothing yet" body="Create one" action={<button type="button">Go</button>} />)
    expect(screen.getByText('Nothing yet')).not.toBeNull()
    expect(screen.getByText('Create one')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Go' })).not.toBeNull()
  })

  it('announces an error and offers retry only when a handler exists', () => {
    const onRetry = vi.fn()
    const { rerender } = render(<ErrorState title="Failed" desc="Try again" retryLabel="Retry" onRetry={onRetry} />)
    expect(screen.getByRole('alert').textContent).toContain('Failed')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledOnce()
    rerender(<ErrorState title="Failed" desc="Try again" retryLabel="Retry" />)
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    rerender(<ErrorState title="Failed" desc="Try again" retryLabel="Retry" secondary={<button type="button">Home</button>} illustration="offline" compact />)
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Home'])
    expect(screen.getByRole('alert').querySelector('svg')?.getAttribute('data-variant')).toBe('offline')
  })

  it('renders a page header with optional description and actions', () => {
    const { rerender } = render(<PageHeader title="Goals" subtitle="Quarter" actions={<button type="button">New</button>} />)
    expect(screen.getByRole('heading', { name: 'Goals' })).not.toBeNull()
    expect(screen.getByText('Quarter')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'New' })).not.toBeNull()
    rerender(<PageHeader title="Goals" />)
    expect(screen.queryByText('Quarter')).toBeNull()
  })

  it('renders a spinner as a decorative element', () => {
    const { container } = render(<kit.Spin />)
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
  })

  it('renders Slider with track percentage, custom formatter, unit, and change handler', () => {
    const onChange = vi.fn()
    const { rerender } = render(<kit.Slider value={14} min={12} max={18} step={1} unit="px" ariaLabel="Font size" onChange={onChange} width={200} />)
    const input = screen.getByRole('slider', { name: 'Font size' }) as HTMLInputElement
    expect(input.value).toBe('14')
    expect(screen.getByText('14 px')).toBeTruthy()
    fireEvent.change(input, { target: { value: '16' } })
    expect(onChange).toHaveBeenCalledWith(16)
    rerender(<kit.Slider value={50} min={0} max={100} ariaLabel="Contrast" formatValue={v => `${v}%`} onChange={onChange} />)
    expect(screen.getByText('50%')).toBeTruthy()
    rerender(<kit.Slider value={5} min={5} max={5} unit="" ariaLabel="Fixed" onChange={onChange} />)
    expect(screen.getByText('5')).toBeTruthy()
    rerender(<kit.Slider value={5} min={0} max={10} ariaLabel="Plain" onChange={onChange} />)
    expect(document.querySelector('output')).toBeNull()
  })

  it('renders SettingSection, SettingCard, and SettingItem', () => {
    render(
      <kit.SettingSection title="General" description="Workspace defaults" action={<button type="button">Reset</button>}>
        <kit.SettingCard>
          <kit.SettingItem label="Density" description="Layout spacing" hint="Applies everywhere" control={<button type="button">Default</button>} />
          <kit.SettingItem label="Quiet" />
        </kit.SettingCard>
      </kit.SettingSection>,
    )
    expect(screen.getByRole('heading', { name: 'General' })).toBeTruthy()
    expect(screen.getByText('Workspace defaults')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reset' })).toBeTruthy()
    expect(screen.getByText('Density')).toBeTruthy()
    expect(screen.getByText('Layout spacing')).toBeTruthy()
    expect(screen.getByText('Applies everywhere')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Default' })).toBeTruthy()
    expect(screen.getByText('Quiet')).toBeTruthy()
  })
})
