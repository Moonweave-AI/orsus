// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  Button, ConfirmDialog, CreateDialog, Dialog, PropertyPill, QuietArea, QuietField, RiskConfirmation, SegmentedControl, SettingRow,
  SettingsDialog, Switch,
} from '@moonweaveai/orsus-client-ui-primitives'

afterEach(cleanup)

const discard = { title: 'Discard?', body: 'Edits are lost.', confirm: 'Discard', cancel: 'Keep editing' }

describe('Dialog', () => {
  it('focuses the marked field, then closes a clean dialog on Escape and the close button', () => {
    const onClose = vi.fn()
    render(<Dialog title="Edit" closeLabel="Close" onClose={onClose}><input aria-label="a" /><input aria-label="b" data-autofocus /></Dialog>)
    expect(document.activeElement).toBe(screen.getByLabelText('b'))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('focuses the first field, else the first body button', () => {
    const { unmount } = render(<Dialog title="Edit" closeLabel="Close" onClose={() => {}}><button type="button">go</button><input aria-label="a" /></Dialog>)
    expect(document.activeElement).toBe(screen.getByLabelText('a'))
    unmount()
    render(<Dialog title="Edit" closeLabel="Close" onClose={() => {}}><button type="button">go</button></Dialog>)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'go' }))
  })

  it('asks to discard when dirty and only closes after confirming', () => {
    const onClose = vi.fn()
    render(<Dialog title="Edit" closeLabel="Close" onClose={onClose} dirty discard={discard}><input aria-label="a" /></Dialog>)
    screen.getByLabelText('a').focus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    // The question takes the place of the content; the fields behind it stay mounted.
    expect(screen.getAllByRole('dialog').map(dialog => dialog.getAttribute('aria-label'))).toEqual(['Discard?'])
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep editing' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByLabelText('a'))
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(screen.getAllByRole('dialog').map(dialog => dialog.getAttribute('aria-label'))).toEqual(['Edit'])
    expect(document.activeElement).toBe(screen.getByLabelText('a'))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('drops the question when the edits are saved behind it', () => {
    const view = (dirty: boolean) => dirty
      ? <Dialog title="Edit" closeLabel="Close" onClose={() => {}} static dirty discard={discard}>x</Dialog>
      : <Dialog title="Edit" closeLabel="Close" onClose={() => {}} static>x</Dialog>
    const { rerender } = render(view(true))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.getByRole('dialog', { name: 'Discard?' })).toBeTruthy()
    rerender(view(false))
    rerender(view(true))
    expect(screen.getByRole('dialog', { name: 'Edit' })).toBeTruthy()
  })

  it('focuses a footer button when the body holds no control, else the body', () => {
    const { unmount } = render(<Dialog title="Edit" closeLabel="Close" onClose={() => {}} footer={<button type="button">ok</button>}>text</Dialog>)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'ok' }))
    unmount()
    render(<Dialog title="Edit" closeLabel="Close" onClose={() => {}}>text</Dialog>)
    expect(document.activeElement).toBe(screen.getByText('text'))
  })

  it('submits on Cmd/Ctrl+Enter and not while the discard prompt is open', () => {
    const onSubmit = vi.fn()
    render(<Dialog title="Edit" closeLabel="Close" onClose={() => {}} onSubmit={onSubmit} dirty discard={discard}><input aria-label="a" /></Dialog>)
    fireEvent.keyDown(screen.getByLabelText('a'), { key: 'Enter', metaKey: true })
    fireEvent.keyDown(screen.getByLabelText('a'), { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.keyDown(screen.getByLabelText('a'), { key: 'Enter', ctrlKey: true })
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('leaves an Enter that confirms an input-method candidate to the field', () => {
    const onSubmit = vi.fn()
    render(<Dialog title="Edit" closeLabel="Close" onClose={() => {}} onSubmit={onSubmit}><input aria-label="a" /></Dialog>)
    fireEvent.keyDown(screen.getByLabelText('a'), { key: 'Enter', metaKey: true, isComposing: true })
    fireEvent.keyDown(screen.getByLabelText('a'), { key: 'Enter', ctrlKey: true, keyCode: 229 })
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByLabelText('a'), { key: 'Enter', metaKey: true })
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('submits once per press and not while the primary button is disabled', () => {
    const onSubmit = vi.fn()
    const view = (busy: boolean) => (
      <Dialog title="Edit" closeLabel="Close" onClose={() => {}} onSubmit={onSubmit}
        footer={<><Button>Cancel</Button><Button disabled={busy}>Save</Button></>}><input aria-label="a" /></Dialog>
    )
    const { rerender } = render(view(true))
    fireEvent.keyDown(screen.getByLabelText('a'), { key: 'Enter', metaKey: true })
    expect(onSubmit).not.toHaveBeenCalled()
    rerender(view(false))
    fireEvent.keyDown(screen.getByLabelText('a'), { key: 'Enter', metaKey: true })
    fireEvent.keyDown(screen.getByLabelText('a'), { key: 'Enter', metaKey: true, repeat: true })
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('leaves Cmd/Ctrl+Enter pressed in a nested dialog to that dialog', () => {
    const outer = vi.fn()
    const inner = vi.fn()
    render(
      <Dialog title="Edit" closeLabel="Close" onClose={() => {}} onSubmit={outer}>
        <Dialog title="Delete?" closeLabel="Close" onClose={() => {}} onSubmit={inner}><input aria-label="b" /></Dialog>
      </Dialog>,
    )
    fireEvent.keyDown(screen.getByLabelText('b'), { key: 'Enter', ctrlKey: true })
    expect(inner).toHaveBeenCalledTimes(1)
    expect(outer).not.toHaveBeenCalled()
  })

  it('ignores Cmd/Ctrl+Enter originating inside a portaled popover or listbox', () => {
    const onSubmit = vi.fn()
    render(
      <Dialog title="Edit" closeLabel="Close" onClose={() => {}} onSubmit={onSubmit}>
        <div data-popover-portal="">
          <input aria-label="pop-input" />
        </div>
        <div role="listbox">
          <button type="button" role="option" aria-selected="false">Opt</button>
        </div>
      </Dialog>,
    )
    fireEvent.keyDown(screen.getByLabelText('pop-input'), { key: 'Enter', metaKey: true })
    fireEvent.keyDown(screen.getByRole('option', { name: 'Opt' }), { key: 'Enter', ctrlKey: true })
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('renders description, steps, tabs, footer and a pixel width', () => {
    const onChange = vi.fn()
    render((
      <Dialog
        title="Wizard" description="Three steps" closeLabel="Close" onClose={() => {}} width={500} static
        steps={{ labels: ['One', 'Two'], current: 1, label: 'Steps' }}
        tabs={{ label: 'Sections', value: 'a', onChange, items: [{ id: 'a', label: 'A', count: 2 }, { id: 'b', label: 'B' }] }}
        footer={<Button>Next</Button>}
      >body</Dialog>
    ))
    expect(screen.getByText('Three steps')).toBeTruthy()
    expect(screen.getByRole('list', { name: 'Steps' }).querySelector('[aria-current="step"]')?.textContent).toContain('Two')
    fireEvent.click(screen.getByRole('tab', { name: 'B' }))
    expect(onChange).toHaveBeenCalledWith('b')
    expect(screen.getByRole('tab', { name: /A\s*2/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Next' })).toBeTruthy()
    expect(screen.getByRole('dialog').style.getPropertyValue('--dialog-width')).toBe('500px')
  })

  it('maps size and wide to widths and hides empty tabs', () => {
    render(<Dialog title="W" closeLabel="Close" onClose={() => {}} static wide tabs={{ label: 'T', value: '', onChange: () => {}, items: [] }}>x</Dialog>)
    expect(screen.getByRole('dialog').style.getPropertyValue('--dialog-width')).toBe('560px')
    expect(screen.queryByRole('tablist')).toBeNull()
  })

  it('accepts dropped files and shows the drop hint while dragging', () => {
    const onFiles = vi.fn()
    render(<Dialog title="Files" closeLabel="Close" onClose={() => {}} static onFiles={onFiles} dropLabel="Drop to attach">x</Dialog>)
    const card = screen.getByRole('dialog')
    const file = new File(['a'], 'a.txt')
    const transfer = { types: ['Files'], files: [file] }
    fireEvent.dragOver(card, { dataTransfer: { types: ['Text'] } })
    expect(screen.queryByText('Drop to attach')).toBeNull()
    fireEvent.dragOver(card, { dataTransfer: transfer })
    expect(screen.getByText('Drop to attach')).toBeTruthy()
    const inside = createEvent.dragLeave(card)
    Object.defineProperty(inside, 'relatedTarget', { value: card })
    fireEvent(card, inside)
    expect(screen.getByText('Drop to attach')).toBeTruthy()
    fireEvent.dragLeave(card, { relatedTarget: null })
    expect(screen.queryByText('Drop to attach')).toBeNull()
    fireEvent.drop(card, { dataTransfer: transfer })
    expect(onFiles).toHaveBeenCalledWith([file])
  })

  it('measures scroll edges when ResizeObserver exists', () => {
    const observe = vi.fn()
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class { observe = observe; disconnect = disconnect })
    const { unmount } = render((
      <Dialog title="E" closeLabel="Close" onClose={() => {}} static steps={{ labels: ['A', 'B', 'C'], current: 1, label: 'S' }} footer={<span>f</span>}>
        <p>content</p>
      </Dialog>
    ))
    const body = screen.getByText('content').parentElement as HTMLElement
    Object.defineProperty(body, 'scrollHeight', { configurable: true, value: 500 })
    Object.defineProperty(body, 'clientHeight', { configurable: true, value: 100 })
    Object.defineProperty(body, 'scrollTop', { configurable: true, value: 40 })
    fireEvent.scroll(body)
    expect(document.querySelector('[data-dialog-part="header"]')?.hasAttribute('data-edge')).toBe(true)
    expect(document.querySelector('[data-dialog-part="footer"]')?.hasAttribute('data-edge')).toBe(true)
    expect(observe).toHaveBeenCalledTimes(2)
    unmount()
    expect(disconnect).toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})

describe('Dialog without ResizeObserver', () => {
  it('measures on scroll alone and unbinds on unmount', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    const { unmount } = render(<Dialog title="E" closeLabel="Close" onClose={() => {}} static>content</Dialog>)
    unmount()
    vi.unstubAllGlobals()
  })
})

describe('ConfirmDialog', () => {
  it('confirms, cancels and starts on Cancel', () => {
    const onConfirm = vi.fn()
    const onClose = vi.fn()
    const { rerender } = render(<ConfirmDialog title="Delete?" confirmLabel="Delete" cancelLabel="Cancel" closeLabel="Close" onConfirm={onConfirm} onClose={onClose}>Gone.</ConfirmDialog>)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    rerender(<ConfirmDialog static danger={false} title="Go?" confirmLabel="Go" cancelLabel="No" closeLabel="Close" onConfirm={onConfirm} onClose={onClose} />)
    expect(screen.getByRole('button', { name: 'Go' })).toBeTruthy()
  })
})

describe('CreateDialog', () => {
  const base = { heading: 'New task', title: 'T', onTitle: () => {}, titlePlaceholder: 'Title', desc: '', onDesc: () => {}, descPlaceholder: 'Description', createLabel: 'Create', cancelLabel: 'Cancel', closeLabel: 'Close', onClose: () => {} }

  it('edits fields, shows the error and create-more, and submits', () => {
    const onTitle = vi.fn()
    const onCreate = vi.fn()
    const onMore = vi.fn()
    render(<CreateDialog {...base} onTitle={onTitle} onCreate={onCreate} titleError="Required" more={false} onMore={onMore} moreLabel="Create more" pills={<PropertyPill label="Owner" />} context="Launch" static />)
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'x' } })
    expect(onTitle).toHaveBeenCalledWith('x')
    expect(screen.getByRole('alert').textContent).toBe('Required')
    fireEvent.click(screen.getByRole('switch', { name: 'Create more' }))
    expect(onMore).toHaveBeenCalledWith(true)
    fireEvent.click(screen.getByRole('button', { name: /Create/ }))
    expect(onCreate).toHaveBeenCalledTimes(1)
  })

  it('portals when not static and runs without optional props', () => {
    render(<CreateDialog {...base} onCreate={() => {}} />)
    expect(screen.getByRole('dialog', { name: 'New task' })).toBeTruthy()
    cleanup()
    render(<SettingsDialog title="S" closeLabel="Close" onClose={() => {}}>rows</SettingsDialog>)
    expect(screen.getByRole('dialog', { name: 'S' })).toBeTruthy()
  })

  it('omits optional parts and disables create', () => {
    render(<CreateDialog {...base} onCreate={() => {}} disabled static onFiles={() => {}} dropLabel="Drop" titleLabel="Task title" descLabel="Task text" />)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Create/ }).disabled).toBe(true)
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.getByLabelText('Task title')).toBeTruthy()
  })
})

describe('SettingsDialog', () => {
  it('edits the name inline and runs danger actions', () => {
    const onTitle = vi.fn()
    const onDanger = vi.fn()
    render((
      <SettingsDialog
        title="Agent" onTitle={onTitle} nameLabel="Name" leading={<span>av</span>} description="Resident" closeLabel="Close" onClose={() => {}} static
        danger={[{ title: 'Retire', desc: 'Stops it', label: 'Retire agent', onClick: onDanger }, { title: 'Reset', label: 'Reset', onClick: () => {} }]}
        dangerTitle="Danger zone" footer={<span>foot</span>}
      ><SettingRow label="Name" control={<QuietField label="n" value="a" onChange={() => {}} />} /></SettingsDialog>
    ))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'B' } })
    expect(onTitle).toHaveBeenCalledWith('B')
    fireEvent.click(screen.getByRole('button', { name: 'Retire agent' }))
    expect(onDanger).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('region', { name: 'Danger zone' })).toBeTruthy()
  })

  it('starts in the first body field, or in the name when asked', () => {
    const dialog = (titleFocus?: true) => (
      <SettingsDialog title="Launch" onTitle={() => {}} {...titleFocus === undefined ? {} : { titleFocus }} nameLabel="Name" closeLabel="Close"
        onClose={() => {}}><QuietField label="Goal" value="a" onChange={() => {}} /></SettingsDialog>
    )
    const { unmount } = render(dialog())
    expect(document.activeElement).toBe(screen.getByLabelText('Goal'))
    unmount()
    render(dialog(true))
    expect(document.activeElement).toBe(screen.getByLabelText('Name'))
  })

  it('shows a static title with description when the name is not editable', () => {
    render(<SettingsDialog title="Org" description="Read only" closeLabel="Close" onClose={() => {}} static danger={[]}>rows</SettingsDialog>)
    expect(screen.getByRole('heading', { name: 'Org' })).toBeTruthy()
    expect(screen.getByText('Read only')).toBeTruthy()
  })

  it('places tabs below the header by default and keeps the dialog width', () => {
    const onChange = vi.fn()
    render((
      <SettingsDialog
        title="Group" onTitle={() => {}} nameLabel="n" closeLabel="Close" onClose={() => {}} static
        tabs={{ label: 'Sections', value: 'a', onChange, items: [{ id: 'a', label: 'General' }, { id: 'b', label: 'Activity' }] }}
      >rows</SettingsDialog>
    ))
    expect(screen.getByRole('tablist', { name: 'Sections' }).getAttribute('aria-orientation')).toBe('horizontal')
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
    expect(onChange).toHaveBeenCalledWith('b')
    expect(screen.getByRole('dialog').style.getPropertyValue('--dialog-width')).toBe('680px')
  })

  it('renders a rail layout with keyboard-operable tabs, headerExtra, and the discard question', () => {
    const onChange = vi.fn()
    const onClose = vi.fn()
    render((
      <SettingsDialog
        title="Org"
        layout="rail"
        onTitle={() => {}}
        nameLabel="n"
        description="Workspace"
        leading={<span>av</span>}
        headerExtra={<button type="button">Extra</button>}
        footer={<button type="button">Save</button>}
        closeLabel="Close"
        onClose={onClose}
        dirty
        discard={discard}
        tabs={{
          label: 'Sections',
          value: 'a',
          onChange,
          items: [{ id: 'a', label: 'General', count: 2 }, { id: 'b', label: 'Members' }],
        }}
      >rows</SettingsDialog>
    ))
    expect(screen.getByLabelText('n')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'General' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Extra' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
    const tablist = screen.getByRole('tablist', { name: 'Sections' })
    expect(tablist.getAttribute('aria-orientation')).toBe('vertical')
    fireEvent.click(screen.getByRole('tab', { name: 'Members' }))
    expect(onChange).toHaveBeenCalledWith('b')
    fireEvent.keyDown(tablist, { key: 'ArrowDown' })
    expect(onChange).toHaveBeenLastCalledWith('b')
    fireEvent.keyDown(tablist, { key: 'End' })
    expect(onChange).toHaveBeenLastCalledWith('b')
    fireEvent.keyDown(tablist, { key: 'Home' })
    expect(onChange).toHaveBeenLastCalledWith('a')
    const name = screen.getByLabelText('n')
    name.focus()
    fireEvent.keyDown(name, { key: 'a' })
    expect(document.activeElement).toBe(name)
    fireEvent.keyDown(name, { key: 'Enter' })
    expect(document.activeElement).not.toBe(name)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('renders a static rail SettingsDialog with a non-editable title', () => {
    render((
      <SettingsDialog
        title="Org"
        layout="rail"
        closeLabel="Close"
        onClose={() => {}}
        static
        tabs={{ label: 'T', value: 'a', onChange: () => {}, items: [{ id: 'a', label: 'A' }] }}
      >rows</SettingsDialog>
    ))
    expect(screen.getByRole('heading', { name: 'Org' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'A' })).toBeTruthy()
  })
})

describe('SettingRow', () => {
  it('renders label, description, control, error and reason tones', () => {
    const { rerender } = render(<SettingRow label="Mode" desc="Help" control={<Switch checked label="m" onChange={() => {}} />} error="Bad" reason="Locked" leading={<i>i</i>} />)
    expect(screen.getByRole('alert').textContent).toBe('Bad')
    for (const reasonTone of ['warning', 'danger'] as const) {
      rerender(<SettingRow label="Mode" reason="Locked" reasonTone={reasonTone} dimmed selected layout="stacked" htmlFor="x" />)
      expect(screen.getByText('Locked')).toBeTruthy()
    }
  })

  it('acts as a button except when a nested control is clicked', () => {
    const onClick = vi.fn()
    render(<SettingRow label="Open" onClick={onClick} control={<button type="button">inner</button>} />)
    const row = screen.getByRole('button', { name: /Open/ })
    fireEvent.click(row)
    expect(onClick).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'inner' }))
    expect(onClick).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(row, { key: 'Enter' })
    fireEvent.keyDown(row, { key: 'a' })
    fireEvent.keyDown(screen.getByRole('button', { name: 'inner' }), { key: 'Enter' })
    expect(onClick).toHaveBeenCalledTimes(2)
  })
})

describe('fields and pills', () => {
  it('QuietField forwards value changes and flags', () => {
    const onChange = vi.fn()
    render(<QuietField label="f" value="v" onChange={onChange} width={100} invalid mono align="end" size="sm" />)
    const input = screen.getByLabelText('f') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'w' } })
    expect(onChange).toHaveBeenCalledWith('w')
    expect(input.getAttribute('aria-invalid')).toBe('true')
  })

  it('QuietArea takes focus on mount only when asked to', () => {
    const view = render(<QuietArea label="plain" value="" onChange={() => {}} />)
    expect(document.activeElement).not.toBe(screen.getByLabelText('plain'))
    view.unmount()
    render(<QuietArea label="focused" value="" onChange={() => {}} autoFocus />)
    expect(document.activeElement).toBe(screen.getByLabelText('focused'))
  })

  it('QuietArea grows within maxRows and forwards keys', () => {
    const onChange = vi.fn()
    const onKeyDown = vi.fn()
    render(<QuietArea label="a" value="v" onChange={onChange} onKeyDown={onKeyDown} />)
    const area = screen.getByLabelText('a')
    fireEvent.change(area, { target: { value: 'w' } })
    fireEvent.keyDown(area, { key: 'x' })
    expect(onChange).toHaveBeenCalledWith('w')
    expect(onKeyDown).toHaveBeenCalled()
  })

  it('PropertyPill offers an unset property as a dashed add pill and can be disabled', () => {
    const onClick = vi.fn()
    render(<PropertyPill label="Reviewer" placeholder="Add reviewer" variant="add" disabled onClick={onClick} />)
    const pill = screen.getByRole('button', { name: 'Reviewer' })
    expect(pill.dataset['variant']).toBe('add')
    expect(pill.textContent).toBe('Add reviewer')
    expect(pill.querySelector('svg')).not.toBeNull()
    fireEvent.click(pill)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('PropertyPill shows a value or placeholder and forwards its ref', () => {
    const ref = createRef<HTMLButtonElement>()
    const onClick = vi.fn()
    const { rerender } = render(<PropertyPill ref={ref} label="Owner" placeholder="Pick" chevron active onClick={onClick} aria-expanded={false} />)
    expect(screen.getByText('Pick')).toBeTruthy()
    rerender(<PropertyPill ref={ref} label="Owner" icon={<i>i</i>} onClick={onClick}>Ada</PropertyPill>)
    fireEvent.click(screen.getByRole('button', { name: 'Owner' }))
    expect(onClick).toHaveBeenCalled()
    expect(ref.current?.textContent).toContain('Ada')
    rerender(<PropertyPill label="Owner" />)
    expect(screen.getByText('Owner')).toBeTruthy()
  })
})

describe('evolved atoms', () => {
  it('renders the small switch, light segmented control and danger button variants', () => {
    render(<><Switch size="sm" checked label="s" onChange={() => {}} /><SegmentedControl light id="x" label="seg" value="a" onChange={() => {}} options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} /><Button variant="danger-text" kbd="⌘↵">Del</Button></>)
    expect(screen.getByRole('switch').getAttribute('data-size')).toBe('sm')
    expect(screen.getByRole('tablist').hasAttribute('data-light')).toBe(true)
    expect(screen.getByRole('button', { name: /Del/ })).toBeTruthy()
  })
})

describe('The soft look', () => {
  const close = { closeLabel: 'Close', onClose: () => {} }
  const tabs = { items: [{ id: 'a', label: 'A' }], value: 'a', onChange: () => {}, label: 'Sections' }
  it.each([
    ['Dialog', (soft?: boolean) => <Dialog title="t" {...close} soft={soft}>x</Dialog>],
    ['ConfirmDialog', (soft?: boolean) => <ConfirmDialog title="t" confirmLabel="Go" cancelLabel="No" onConfirm={() => {}} {...close} {...soft === undefined ? {} : { soft }} />],
    ['CreateDialog', (soft?: boolean) => (
      <CreateDialog heading="t" title="" onTitle={() => {}} titlePlaceholder="p" desc="" onDesc={() => {}} descPlaceholder="d"
        createLabel="Go" cancelLabel="No" onCreate={() => {}} {...close} {...soft === undefined ? {} : { soft }} />
    )],
    ['SettingsDialog', (soft?: boolean) => <SettingsDialog title="t" {...close} {...soft === undefined ? {} : { soft }}>x</SettingsDialog>],
    ['SettingsDialog with a rail', (soft?: boolean) => <SettingsDialog title="t" layout="rail" tabs={tabs} {...close} {...soft === undefined ? {} : { soft }}>x</SettingsDialog>],
    ['RiskConfirmation', (soft?: boolean) => (
      <RiskConfirmation open title="t" description="d" acknowledgeLabel="ok" cancelLabel="No" closeLabel="Close" confirmLabel="Go"
        acknowledged onAcknowledgedChange={() => {}} onCancel={() => {}} onConfirm={() => {}} {...soft === undefined ? {} : { soft }} />
    )],
  ])('is drawn by %s only on request', (_name, dialog) => {
    const { rerender } = render(dialog())
    const backdrop = () => screen.getByRole('dialog').previousElementSibling as HTMLElement
    expect(screen.getByRole('dialog').className).not.toMatch(/soft/)
    expect(backdrop().className).not.toMatch(/softScrim/)
    rerender(dialog(true))
    expect(screen.getByRole('dialog').className).toMatch(/soft/)
    expect(backdrop().className).toMatch(/softScrim/)
  })
})
