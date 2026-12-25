// @vitest-environment jsdom
/** Coverage tests for lab AgentApproval, Blocks, InlineProperty, Agent and DecisionPanel. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IconPlusOutlineRegular, kit } from '../src/index.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

const actor: kit.Actor = { name: 'Atlas', avatar: <span>A</span> }

describe('lab AgentApproval, ApprovalBanner and AgentDone', () => {
  it('handles repeatable scopes, revoke/undo toasts, risk levels, fold=false and keyboard shortcuts', () => {
    const push = vi.fn()
    const onDecide = vi.fn()
    const onRevoke = vi.fn()

    const { rerender } = render(
      <kit.LabToastContext.Provider value={push}>
        <kit.AgentApproval
          actor={actor}
          title="Run deploy"
          why="Updates production"
          rows={[['Target', 'prod']]}
          preview={<code>deploy.sh</code>}
          risk="high"
          repeatable
          globalKeys
          onDecide={onDecide}
          onRevoke={onRevoke}
        />
      </kit.LabToastContext.Provider>,
    )

    // Pick 'hour' scope from dropdown -> folds with allowedByFor + Revoke
    fireEvent.click(screen.getByRole('button', { name: kit.en.howLong }))
    fireEvent.click(screen.getByRole('menuitem', { name: kit.en.allowHour }))
    expect(onDecide).toHaveBeenCalledWith({ decision: 'allow', scope: 'hour' })
    fireEvent.click(screen.getByRole('button', { name: kit.en.revoke }))
    expect(onRevoke).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith({ v: 'info', title: kit.en.allowanceRevoked })

    // Pick 'once', 'session', 'always' branches via dropdown
    fireEvent.click(screen.getByRole('button', { name: kit.en.howLong }))
    fireEvent.click(screen.getByRole('menuitem', { name: kit.en.allowOnce }))
    fireEvent.click(screen.getByRole('button', { name: kit.en.undo }))

    // Keyboard: D denies -> folds with deniedBy + Undo; keys ignored while done
    fireEvent.keyDown(document.body, { key: 'x' })
    fireEvent.keyDown(document.body, { key: 'D' })
    expect(onDecide).toHaveBeenLastCalledWith({ decision: 'deny', scope: 'once' })
    fireEvent.keyDown(document.body, { key: 'Enter', metaKey: true })
    fireEvent.click(screen.getByRole('button', { name: kit.en.undo }))
    expect(push).toHaveBeenLastCalledWith({ v: 'info', title: kit.en.denialWithdrawn })

    // Keyboard: Ctrl+Enter allows; key inside input ignored
    const inp = document.createElement('input')
    document.body.appendChild(inp)
    fireEvent.keyDown(inp, { key: 'D' })
    inp.remove()
    fireEvent.keyDown(document.body, { key: 'Enter', ctrlKey: true })
    expect(onDecide).toHaveBeenLastCalledWith({ decision: 'allow', scope: 'once' })

    // Non-folding low-risk card disappears after decision
    rerender(
      <kit.AgentApproval
        actor={actor}
        title="One-off"
        consequence="Deletes cache"
        risk="low"
        fold={false}
        onDecide={onDecide}
      />,
    )
    // Click Allow button directly on a fresh non-folded instance
    cleanup()
    const { container } = render(
      <kit.AgentApproval actor={actor} title="One-off" risk="low" fold={false} onDecide={onDecide} />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Allow/ }))
    expect(container.firstChild).toBeNull()
  })

  it('blocks self-approval and locked approvals, and renders ApprovalBanner and AgentDone', () => {
    const onDecide = vi.fn()
    const onUndo = vi.fn()
    render(
      <>
        <kit.AgentApproval actor={actor} approver="Atlas" title="Self req" repeatable onDecide={onDecide} />
        <kit.AgentApproval actor={actor} title="Locked req" lock={{ title: 'View only', body: 'Cannot approve' }} globalKeys onDecide={onDecide} />
        <kit.ApprovalBanner actor={actor} text="Waiting" itemId="42" />
        <kit.ApprovalBanner actor={actor} text="General" />
        <kit.AgentDone actor={actor} text="Archived" source="Rule 1" onUndo={onUndo} />
        <kit.AgentDone actor={actor} text="Auto" />
      </>,
    )

    // Self-approval blocks allow via keyboard inside card, but allows deny
    const selfCard = screen.getByRole('group', { name: 'Self req' })
    fireEvent.keyDown(selfCard, { key: 'Enter', metaKey: true })
    expect(onDecide).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Deny/ }))
    expect(onDecide).toHaveBeenCalledWith({ decision: 'deny', scope: 'once' })

    // Locked card ignores global D key
    fireEvent.keyDown(document.body, { key: 'd' })
    expect(onDecide).toHaveBeenCalledTimes(1)

    // ApprovalBanner hrefs
    expect(screen.getByText('Waiting').closest('a')?.getAttribute('href')).toBe('#/inbox/42')
    expect(screen.getByText('General').closest('a')?.getAttribute('href')).toBe('#/inbox')

    // AgentDone undo hides the row
    const undoButtons = screen.getAllByRole('button', { name: kit.en.undo })
    fireEvent.click(undoButtons[1] as HTMLElement)
    expect(onUndo).toHaveBeenCalledOnce()
    expect(screen.queryByText('Archived')).toBeNull()
  })
})

describe('lab Blocks', () => {
  it('renders PageFrame, RailHeader, PeekFrame inside OverlayPanel without Pin/Fullscreen, PropertyGrid and Disclosure', () => {
    const onPrev = vi.fn()
    const onNext = vi.fn()
    const onCopy = vi.fn()
    const onClose = vi.fn()
    const onPropClick = vi.fn()

    function FrameHost() {
      const { setFull } = kit.usePageFullWidth('pf-1')
      return (
        <div>
          <button type="button" onClick={() => { setFull(true) }}>widen</button>
          <kit.PageFrame pageId="pf-1" fullWidthToggle width="read"><span>ReadCol</span></kit.PageFrame>
          <kit.PageFrame pageId="pf-1" fullWidthToggle width="bleed"><span>BleedCol</span></kit.PageFrame>
        </div>
      )
    }

    render(
      <>
        <FrameHost />
        <kit.RailHeader title="Tasks" count={4} actions={<button type="button">New</button>} />
        <kit.OverlayPanel open onClose={onClose} dockKey="blk.peek" defaultDocked={false} label="Peek">
          <kit.PeekFrame onPrev={onPrev} onNext={onNext} onCopy={onCopy} onClose={onClose} actions={<span>Act</span>}>
            <kit.PropertyGrid>
              <kit.PropertyRow label="Owner" onClick={onPropClick}>Ada</kit.PropertyRow>
              <kit.PropertyRow label="Status">Open</kit.PropertyRow>
            </kit.PropertyGrid>
          </kit.PeekFrame>
        </kit.OverlayPanel>
        <kit.PeekFrame variant="panel" title="Details" onClose={onClose}><span>PanelBody</span></kit.PeekFrame>
        <kit.Disclosure summary="More" count={2}><span>Hidden</span></kit.Disclosure>
      </>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'widen' }))
    expect(screen.getByText('ReadCol').parentElement?.getAttribute('data-w')).toBe('full')
    expect(screen.getByText('BleedCol').parentElement?.getAttribute('data-w')).toBe('bleed')

    // Inside a dockable panel the header's options menu holds float/pin and copy link.
    expect(screen.queryByRole('button', { name: kit.en.pinBesidePage })).toBeNull()
    expect(screen.queryByRole('button', { name: kit.en.unpinFloatOverPage })).toBeNull()
    expect(screen.queryByRole('button', { name: kit.en.openAsPage })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: kit.en.detailOptions }))
    expect(screen.getByRole('menuitem', { name: kit.en.pinPanel })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: kit.en.copyLink }))
    expect(onCopy).toHaveBeenCalledOnce()

    fireEvent.click(screen.getByRole('button', { name: 'Ada' }))
    expect(onPropClick).toHaveBeenCalledOnce()

    const discBtn = screen.getByRole('button', { name: /More/ })
    expect(discBtn.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(discBtn)
    expect(discBtn.getAttribute('aria-expanded')).toBe('true')
  })

  it('handles SettingRow, ListRow, StatusChip, KeyHintBar and useKeyboardList', () => {
    const onSettingClick = vi.fn()
    const onInnerBtn = vi.fn()
    const onRowClick = vi.fn()
    const onCheck = vi.fn()
    const onChipClick = vi.fn()
    const onOpen = vi.fn()
    const onToggle = vi.fn()
    const onCustomKey = vi.fn((k: string) => k === 'r')
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    function ListHost({ count }: { count: number }) {
      const kb = kit.useKeyboardList({ count, onOpen, onToggle, onKey: onCustomKey })
      return (
        <div data-testid="kblist" {...kb.containerProps}>
          <input aria-label="kb-input" />
          {Array.from({ length: count }, (_, i) => (
            <div key={i} data-testid={`kb-${i}`} {...kb.itemProps(i)}>{`Row ${i}`}</div>
          ))}
        </div>
      )
    }

    const { rerender } = render(
      <>
        <kit.SettingRow
          label="Alerts"
          desc="Send mail"
          layout="stacked"
          leading={<span>L</span>}
          dimmed
          selected
          reason="Blocked"
          reasonTone="danger"
          control={<button type="button" onClick={onInnerBtn}>Inner</button>}
          error="Failed"
          onClick={onSettingClick}
        />
        <kit.SettingRow label="Warn" reason="Caution" reasonTone="warning" />
        <kit.SettingRow label="Info" reason="Note" />
        <kit.ListRow
          leading={<span>Art</span>}
          title="Item 1"
          subtitle="Sub 1"
          badges={<span>B</span>}
          actions={<button type="button">Act</button>}
          meta="2m"
          trailing={<span>T</span>}
          unread
          selected
          onClick={onRowClick}
          check={{ checked: true, anyChecked: true, onChange: onCheck }}
        />
        <kit.ListRow title="Item 2" dense disabled />
        <kit.ListRow title="Item 3" active check={{ checked: false, onChange: onCheck, label: 'Pick 3' }} />
        <kit.StatusChip tone="on">On</kit.StatusChip>
        <kit.StatusChip tone="ok">Ok</kit.StatusChip>
        <kit.StatusChip tone="danger">Err</kit.StatusChip>
        <kit.StatusChip tone="unset">Unset</kit.StatusChip>
        <kit.StatusChip tone="warning" icon={IconPlusOutlineRegular} onClick={onChipClick}>Warn</kit.StatusChip>
        <kit.StatusChip>Neutral</kit.StatusChip>
        <kit.KeyHintBar hints={[{ keys: ['J', 'K'], label: 'Move' }, { keys: ['Esc'], label: 'Delete all', destructive: true }]} />
        <ListHost count={3} />
      </>,
    )

    // SettingRow click vs inner button click vs keyboard Enter/Space/other
    const srow = screen.getByRole('button', { name: /Alerts/ })
    fireEvent.click(srow)
    expect(onSettingClick).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Inner' }))
    expect(onInnerBtn).toHaveBeenCalledTimes(1)
    expect(onSettingClick).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(srow, { key: 'Enter' })
    fireEvent.keyDown(srow, { key: ' ' })
    fireEvent.keyDown(srow, { key: 'a' })
    expect(onSettingClick).toHaveBeenCalledTimes(3)

    // ListRow checkbox stops propagation; Enter/Space activates row
    fireEvent.click(screen.getByRole('checkbox', { name: kit.en.selectRow }))
    expect(onCheck).toHaveBeenCalledTimes(1)
    expect(onRowClick).not.toHaveBeenCalled()
    const row1 = screen.getByText('Item 1').closest('[role="listitem"]') as HTMLElement
    fireEvent.keyDown(row1, { key: 'Enter' })
    fireEvent.keyDown(row1, { key: ' ' })
    fireEvent.keyDown(row1, { key: 'x' })
    expect(onRowClick).toHaveBeenCalledTimes(2)

    // StatusChip button click
    fireEvent.click(screen.getByRole('button', { name: 'Warn' }))
    expect(onChipClick).toHaveBeenCalledOnce()

    // KeyHintBar drops destructive Esc hint and logs error
    expect(errSpy).toHaveBeenCalled()
    expect(screen.queryByText('Delete all')).toBeNull()
    expect(screen.getByText('Move')).toBeTruthy()

    // useKeyboardList navigation
    const kblist = screen.getByTestId('kblist')
    fireEvent.keyDown(screen.getByLabelText('kb-input'), { key: 'j' })
    fireEvent.keyDown(kblist, { key: 'j', metaKey: true })
    fireEvent.keyDown(kblist, { key: 'j' })
    fireEvent.keyDown(kblist, { key: 'ArrowUp' })
    fireEvent.keyDown(kblist, { key: 'End' })
    fireEvent.keyDown(kblist, { key: 'Home' })
    fireEvent.keyDown(kblist, { key: 'Enter' })
    fireEvent.keyDown(kblist, { key: 'x' })
    fireEvent.keyDown(kblist, { key: 'r' })
    fireEvent.keyDown(kblist, { key: 'z' })
    fireEvent.click(screen.getByTestId('kb-2'))
    expect(onOpen).toHaveBeenCalledWith(0)
    expect(onToggle).toHaveBeenCalledWith(0)
    expect(onCustomKey).toHaveBeenCalledWith('r', 0)

    rerender(<ListHost count={1} />)
    expect(screen.getByTestId('kb-0').getAttribute('aria-selected')).toBe('true')
  })
})

describe('lab InlineProperty and DatePicker', () => {
  it('edits text, number, date, select and person inline properties', () => {
    const onText = vi.fn()
    const onNum = vi.fn()
    const onDate = vi.fn()
    const onSelect = vi.fn()
    const onPerson = vi.fn()

    const selectOpts: kit.Opt<string>[] = Array.from({ length: 7 }, (_, i) => ({
      id: `s${i}`, label: `Opt ${i}`, art: <span>*</span>,
    }))
    const personOpts: kit.Opt<string>[] = [
      { id: 'u1', label: 'Ada', sub: 'Human' },
      { id: 'a1', label: 'Atlas', sub: 'Agent' },
    ]

    function Host() {
      const [date, setDate] = useState<string | null>(null)
      return (
        <kit.PropertyGrid>
          <kit.InlineProperty kind="text" label="Name" value="" placeholder="No name" onChange={onText} />
          <kit.InlineProperty kind="number" label="Weight" value={10} unit="kg" onChange={onNum} />
          <kit.InlineProperty kind="number" label="PlainNum" value={5} onChange={onNum} />
          <kit.InlineProperty kind="number" label="EmptyNum" value={null} onChange={onNum} />
          <kit.InlineProperty kind="date" label="Due" value={date} locale="en-US" onChange={(v) => { setDate(v); onDate(v) }} />
          <kit.InlineProperty kind="date" label="DueDef" value={null} onChange={onDate} />
          <kit.InlineProperty kind="select" label="Status" value="s0" options={selectOpts} onChange={onSelect} />
          <kit.InlineProperty kind="select" label="ReadOnlySel" value={null} options={selectOpts} readOnly onChange={onSelect} />
          <kit.InlineProperty kind="person" label="Owners" value={['u1', 'a1']} options={personOpts} multiple onChange={onPerson} />
        </kit.PropertyGrid>
      )
    }

    render(<Host />)

    // Text: open -> commit -> reopen -> cancel
    fireEvent.click(screen.getByRole('button', { name: 'Name · No name' }))
    const textInp = screen.getByLabelText('Name')
    textInp.textContent = '  Hello  '
    fireEvent.input(textInp)
    fireEvent.keyDown(textInp, { key: 'Enter' })
    expect(onText).toHaveBeenCalledWith('Hello')
    fireEvent.click(screen.getByRole('button', { name: 'Name · No name' }))
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Escape' })

    // Number: valid, NaN (keeps previous), empty (null)
    fireEvent.click(screen.getByRole('button', { name: /10/ }))
    const numInp = screen.getByLabelText('Weight')
    numInp.textContent = '25'
    fireEvent.input(numInp)
    fireEvent.keyDown(numInp, { key: 'Enter' })
    expect(onNum).toHaveBeenLastCalledWith(25)

    fireEvent.click(screen.getByRole('button', { name: /10/ }))
    const numInp2 = screen.getByLabelText('Weight')
    numInp2.textContent = 'abc'
    fireEvent.input(numInp2)
    fireEvent.keyDown(numInp2, { key: 'Enter' })
    expect(onNum).toHaveBeenLastCalledWith(10)

    fireEvent.click(screen.getByRole('button', { name: /10/ }))
    const numInp3 = screen.getByLabelText('Weight')
    numInp3.textContent = ''
    fireEvent.input(numInp3)
    fireEvent.keyDown(numInp3, { key: 'Enter' })
    expect(onNum).toHaveBeenLastCalledWith(null)

    // Date: open, prev/next month, pick day, reopen and clear date, close with Escape
    const dueBtn = document.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]') as HTMLButtonElement
    fireEvent.click(dueBtn)
    fireEvent.click(screen.getByRole('button', { name: kit.en.previousMonth }))
    fireEvent.click(screen.getByRole('button', { name: kit.en.nextMonth }))
    const cells = screen.getAllByRole('gridcell')
    fireEvent.click(cells[15] as HTMLElement)
    expect(onDate).toHaveBeenCalled()

    // Reopen and clear date
    fireEvent.click(dueBtn)
    fireEvent.click(screen.getByRole('button', { name: kit.en.clearDate }))
    expect(onDate).toHaveBeenLastCalledWith(null)
    // Open and close via Escape
    fireEvent.click(dueBtn)
    fireEvent.keyDown(document, { key: 'Escape' })

    // Select: open and pick option
    fireEvent.click(screen.getByRole('button', { name: /Opt 0/ }))
    fireEvent.click(screen.getByRole('option', { name: /Opt 1/ }))
    expect(onSelect).toHaveBeenCalledWith('s1')

    // Person: open and toggle option
    fireEvent.click(screen.getByRole('button', { name: /Ada/ }))
    fireEvent.click(screen.getByRole('option', { name: /Ada/ }))
    expect(onPerson).toHaveBeenCalledWith(['a1'])
  })
})

describe('lab Agent activity, presence and avatars', () => {
  it('handles every AgentEvent, timers, heavy slot cap, reduced motion and AgentPresence variants', () => {
    vi.useFakeTimers()
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })))

    function ActivityProbe() {
      const actState = kit.useAgentActivity('ag-1')
      return (
        <div>
          <span data-testid="act">{actState.activity}</span>
          <button type="button" onClick={() => { actState.set('thinking') }}>set-think</button>
          <button type="button" onClick={() => { actState.emit('mention') }}>emit-mention</button>
        </div>
      )
    }

    render(
      <>
        <ActivityProbe />
        <kit.AgentPresence agentId="ag-1" />
        <kit.AgentPresence variant="ring" activity="tool"><span>child</span></kit.AgentPresence>
        <kit.AgentPresence />
        {Array.from({ length: 5 }, (_, i) => (
          <kit.AgentAvatar key={i} agentId={`heavy-${i}`} name={i === 0 ? 'Atlas' : undefined} live size={i === 0 ? 32 : 24} />
        ))}
        <kit.AgentAvatar agentId="off-ag" activity="offline" presence={false} />
        <kit.AgentAvatar agentId="pause-ag" activity="paused" />
      </>,
    )

    // mention from idle -> listening -> back to idle after 1600ms; also trigger reaction on heavy-0
    act(() => { kit.emitAgentEvent('heavy-0', 'mention') })
    fireEvent.click(screen.getByRole('button', { name: 'emit-mention' }))
    expect(screen.getByTestId('act').textContent).toBe('listening')
    // typed-to while already listening -> back='idle'
    act(() => { kit.emitAgentEvent('ag-1', 'typed-to') })
    act(() => { vi.advanceTimersByTime(1700) })
    expect(screen.getByTestId('act').textContent).toBe('idle')

    // mention while thinking -> does not switch to listening
    fireEvent.click(screen.getByRole('button', { name: 'set-think' }))
    act(() => { kit.emitAgentEvent('ag-1', 'mention') })
    expect(screen.getByTestId('act').textContent).toBe('thinking')

    // All remaining events
    act(() => {
      kit.emitAgentEvent('ag-1', 'tool-start', { kind: 'read' })
      kit.emitAgentEvent('ag-1', 'tool-start', { kind: 'search' })
      kit.emitAgentEvent('ag-1', 'tool-start', { kind: 'write' })
      kit.emitAgentEvent('ag-1', 'tool-start', { kind: 'run' })
      kit.emitAgentEvent('ag-1', 'tool-end')
      vi.advanceTimersByTime(300)
      kit.emitAgentEvent('ag-1', 'token')
      kit.emitAgentEvent('ag-1', 'token') // within 250ms -> skips tick
      kit.emitAgentEvent('ag-1', 'approval-asked')
      kit.emitAgentEvent('ag-1', 'approval-answered')
      kit.emitAgentEvent('ag-1', 'error')
      kit.emitAgentEvent('ag-1', 'token') // blocked cannot be overwritten by routine work
      kit.emitAgentEvent('ag-1', 'resume')
      kit.emitAgentEvent('ag-1', 'handoff')
      vi.advanceTimersByTime(2500)
      kit.emitAgentEvent('ag-1', 'done')
      vi.advanceTimersByTime(6100)
      kit.emitAgentEvent('ag-1', 'pause')
      kit.emitAgentEvent('ag-1', 'resume')
      kit.emitAgentEvent('ag-1', 'offline')
      kit.emitAgentEvent('ag-1', 'online')
    })
    expect(screen.getByTestId('act').textContent).toBe('idle')
  })

  it('defaults AgentAvatar live to false, allows 24 concurrent live heavy renderers, and wakes waiters when slots release', () => {
    expect(kit.MAX_HEAVY).toBe(24)
    const { container, rerender } = render(
      <>
        {Array.from({ length: kit.MAX_HEAVY + 2 }, (_, i) => (
          <kit.AgentAvatar key={i} agentId={`slot-${i}`} live />
        ))}
        <kit.AgentAvatar agentId="static-ag" />
      </>,
    )
    expect(container.querySelectorAll('[data-bot-live="true"]')).toHaveLength(kit.MAX_HEAVY)
    expect(container.querySelectorAll('svg')).toHaveLength(3)
    // Unmounting two active avatars releases their slots and wakes both queued waiters.
    rerender(
      <>
        {Array.from({ length: kit.MAX_HEAVY }, (_, i) => (
          <kit.AgentAvatar key={i + 2} agentId={`slot-${i + 2}`} live />
        ))}
      </>,
    )
    expect(container.querySelectorAll('[data-bot-live="true"]')).toHaveLength(kit.MAX_HEAVY)
    expect(container.querySelectorAll('svg')).toHaveLength(0)
  })
})

describe('lab DecisionPanel and previews', () => {
  const options: kit.DecisionOption[] = [
    { id: 'a', label: 'Approve', desc: 'Safe', recommended: true },
    { id: 'b', label: 'Defer' },
    { id: 'c', label: 'Reject', decline: true },
  ]

  it('renders buttons, list, ack, headless, lock variants, previews and keyboard shortcuts', () => {
    const onChoose = vi.fn()
    const onLink = vi.fn()

    const { rerender } = render(
      <>
        <kit.DecisionPanel
          kindLabel="Deploy"
          icon={IconPlusOutlineRegular}
          risk="high"
          riskLabel="High"
          failedLabel="Failed"
          reason="Touches prod"
          riskNote="Irreversible"
          summary="Summary text"
          context={<p>Ctx</p>}
          contextState="2 msgs"
          details={<p>Det</p>}
          detailsState="3 args"
          focusKey="dp.test"
          preview={
            <>
              <kit.CommandPreview danger>rm -rf /tmp/x</kit.CommandPreview>
              <kit.CommandPreview>echo ok</kit.CommandPreview>
              <kit.DraftPreview fields={[['To', 'team@example.com']]} body="Hello" />
              <kit.DiffPreview caption="2 files" files={[['a.ts', 5, 2]]} />
            </>
          }
          note={{ placeholder: 'Add note' }}
          options={options}
          onChoose={onChoose}
          globalKeys
        />
      </>,
    )

    // Shortcuts with empty note first
    fireEvent.keyDown(document.body, { key: '1' })
    fireEvent.keyDown(document.body, { key: 'Enter', metaKey: true })
    fireEvent.click(screen.getByRole('button', { name: /Defer/ }))
    onChoose.mockClear()

    // Type note, then trigger shortcuts: 1, Cmd+Enter, D, and button click
    const noteInp = screen.getByPlaceholderText('Add note')
    fireEvent.change(noteInp, { target: { value: 'LGTM' } })
    fireEvent.keyDown(noteInp, { key: '1' }) // ignored inside input
    expect(onChoose).not.toHaveBeenCalled()

    fireEvent.keyDown(document.body, { key: '1' })
    expect(onChoose).toHaveBeenLastCalledWith(options[0], { note: 'LGTM' })
    fireEvent.keyDown(document.body, { key: 'Enter', metaKey: true })
    expect(onChoose).toHaveBeenLastCalledWith(options[0], { note: 'LGTM' })
    fireEvent.keyDown(document.body, { key: 'd' })
    expect(onChoose).toHaveBeenLastCalledWith(options[2])
    fireEvent.keyDown(document.body, { key: 'x' })
    fireEvent.click(screen.getByRole('button', { name: /Defer/ }))
    expect(onChoose).toHaveBeenLastCalledWith(options[1], { note: 'LGTM' })

    // Headless + medium risk + list style + freeText + without focusKey
    rerender(
      <kit.DecisionPanel
        header={false}
        kindLabel="Question"
        risk="medium"
        riskLabel="Med"
        failedLabel="Err"
        riskNote="Only note"
        context={<p>Ctx</p>}
        contextLabel="History"
        details={<p>Det</p>}
        detailsLabel="Args"
        answerStyle="list"
        freeText={{ placeholder: 'Other...' }}
        options={options}
        onChoose={onChoose}
      />,
    )
    // Keydown outside card when !globalKeys is ignored
    fireEvent.keyDown(document.body, { key: '1' })
    fireEvent.click(screen.getByRole('button', { name: /Approve/ }))
    const freeInp = screen.getByPlaceholderText('Other...')
    // Submit empty -> noop
    fireEvent.submit(freeInp.closest('form') as HTMLFormElement)
    fireEvent.change(freeInp, { target: { value: 'Custom answer' } })
    fireEvent.submit(freeInp.closest('form') as HTMLFormElement)
    expect(onChoose).toHaveBeenLastCalledWith({ id: 'text', label: 'Custom answer' }, { text: 'Custom answer' })

    // ack style + low risk header
    rerender(
      <kit.DecisionPanel
        kindLabel="Notice"
        risk="low"
        riskLabel="Low"
        answerStyle="ack"
        link={{ label: 'View', onClick: onLink }}
        options={[{ id: 'ok', label: 'Got it' }]}
        onChoose={onChoose}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'View' }))
    expect(onLink).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: /Got it/ }))
    expect(onChoose).toHaveBeenLastCalledWith({ id: 'ok', label: 'Got it' })

    // lock variants: offline, denied, viewer (with actions) + medium header + headless failedLabel only
    rerender(
      <>
        <kit.DecisionPanel kindLabel="MedHead" risk="medium" riskLabel="Med" options={options} onChoose={onChoose} />
        <kit.DecisionPanel kindLabel="FailOnly" header={false} failedLabel="ErrOnly" options={options} onChoose={onChoose} />
        <kit.DecisionPanel kindLabel="L1" lock={{ kind: 'offline', title: 'Off', body: 'No net' }} options={options} onChoose={onChoose} globalKeys />
        <kit.DecisionPanel kindLabel="L2" lock={{ kind: 'denied', title: 'No', body: 'Denied', actions: <button type="button">Request</button> }} options={options} onChoose={onChoose} />
        <kit.DecisionPanel kindLabel="L3" header={false} risk="high" riskLabel="H" lock={{ kind: 'viewer', title: 'View', body: 'Readonly' }} options={options} onChoose={onChoose} />
      </>,
    )
    const callsBefore = onChoose.mock.calls.length
    fireEvent.keyDown(document.body, { key: '1' })
    expect(onChoose).toHaveBeenCalledTimes(callsBefore)
  })
})
