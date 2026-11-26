// @vitest-environment jsdom
/** Trailing-edge sheets under the one-right-panel coordinator and inside a side peek. */
import { StrictMode, useState, type ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Modal } from '../src/Modal.tsx'
import { Sheet } from '../src/Sheet.tsx'
import { DialogTrailContext, type DialogTrail } from '../src/DialogTrailContext.ts'
import { RightPanelContext, type RightPanelHost } from '../src/RightPanelContext.ts'
import { SidePeekContext } from '../src/SidePeekContext.ts'
import { closeTopModal } from '../src/useModalLayer.ts'

afterEach(cleanup)

/** A one-slot host with the frame coordinator's admission rules. */
function slot() {
  let holder: (() => boolean) | undefined
  const claims = vi.fn()
  const host: RightPanelHost = {
    occupied: () => holder !== undefined,
    claim: (requestClose) => {
      claims()
      if (holder !== undefined && !holder()) return undefined
      holder = requestClose
      return () => { if (holder === requestClose) holder = undefined }
    },
  }
  return { host, claims }
}

function Owned({ name, locked = false, children }: { name: string; locked?: boolean; children?: ReactNode }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" onClick={() => { setOpen(true) }}>Open {name}</button>
    <Sheet open={open} title={name} closeLabel={`Close ${name}`} onClose={() => { if (!locked) setOpen(false) }}>
      {children}
    </Sheet>
  </>
}

const open = async (name: string) => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: `Open ${name}`, hidden: true })) })
}
const names = () => screen.queryAllByRole('dialog').map(dialog => dialog.getAttribute('aria-label'))

it('closes the open sheet for a new one and frees the slot on close', async () => {
  const { host } = slot()
  render(<StrictMode><RightPanelContext.Provider value={host}><Owned name="first" /><Owned name="second" /></RightPanelContext.Provider></StrictMode>)
  await open('first')
  expect(names()).toEqual(['first'])
  await open('second')
  expect(names()).toEqual(['second'])
  fireEvent.click(screen.getByRole('button', { name: 'Close second' }))
  expect(names()).toEqual([])
  expect(host.occupied()).toBe(false)
})

it('aborts the new sheet when the open one refuses to close', async () => {
  const { host } = slot()
  render(<RightPanelContext.Provider value={host}><Owned name="draft" locked /><Owned name="second" /></RightPanelContext.Provider>)
  await open('draft')
  await open('second')
  expect(names()).toEqual(['draft'])
  // The refused owner was told to close, so asking again is a new attempt.
  await open('second')
  expect(names()).toEqual(['draft'])
})

it('drops a pending claim when its owner closes first', async () => {
  const { host, claims } = slot()
  const tree = (second: boolean) => <RightPanelContext.Provider value={host}>
    <Sheet open title="first" closeLabel="Close first" onClose={() => {}} />
    <Sheet open={second} title="second" closeLabel="Close second" onClose={() => {}} />
  </RightPanelContext.Provider>
  const view = render(tree(false))
  claims.mockClear()
  // Both commits land before the queued claim runs.
  view.rerender(tree(true))
  view.rerender(tree(false))
  await act(async () => {})
  expect(claims).not.toHaveBeenCalled()
  expect(names()).toEqual(['first'])
})

it('leaves nested sheets and centred dialogs outside the right panel', async () => {
  const { host, claims } = slot()
  render(<RightPanelContext.Provider value={host}>
    <Owned name="parent"><Owned name="child" /></Owned>
    <Modal open={false} title="centred" closeLabel="Close" onClose={() => {}} />
  </RightPanelContext.Provider>)
  await open('parent')
  await open('child')
  expect(names()).toEqual(['parent', 'child'])
  expect(claims).toHaveBeenCalledOnce()
})

function Peek({ children, guard }: { children: ReactNode; guard: (close: () => boolean) => () => void }) {
  const [body, setBody] = useState<HTMLDivElement | null>(null)
  return <div role="dialog" aria-modal="true" aria-label="Peek">
    <div ref={setBody} data-testid="cover" />
    <SidePeekContext.Provider value={{ body, guard }}>{children}</SidePeekContext.Provider>
  </div>
}

it('renders a sheet inside a peek in place, with a back control and no second dialog', () => {
  const { host, claims } = slot()
  const register = vi.fn<DialogTrail['register']>(() => () => {})
  const trail: DialogTrail = { register, rename: vi.fn(), renderTrail: () => null }
  const guards: (() => boolean)[] = []
  const guard = vi.fn((close: () => boolean) => { guards.push(close); return () => {} })
  const onClose = vi.fn()
  function Inner() {
    const [shown, setShown] = useState(true)
    return <Sheet open={shown} title="Inner" description="Details" closeLabel="Back to peek" footer={<button type="button">Save</button>}
      onClose={() => { onClose(); setShown(false) }}><span>Fields</span></Sheet>
  }
  render(<DialogTrailContext.Provider value={trail}><RightPanelContext.Provider value={host}>
    <Peek guard={guard}><Inner /></Peek>
  </RightPanelContext.Provider></DialogTrailContext.Provider>)
  expect(names()).toEqual(['Peek'])
  const region = screen.getByRole('region', { name: 'Inner' })
  expect(region.parentElement).toBe(screen.getByTestId('cover'))
  expect(within(region).getByText('Details')).toBeTruthy()
  expect(within(region).getByText('Fields')).toBeTruthy()
  expect(within(region).getByRole('button', { name: 'Save' })).toBeTruthy()
  expect(claims).not.toHaveBeenCalled()
  expect(register).not.toHaveBeenCalled()
  let closed: boolean | undefined
  act(() => { closed = guards[0]!() })
  expect(closed).toBe(true)
  expect(onClose).toHaveBeenCalledOnce()
  expect(screen.queryByRole('region')).toBeNull()
})

it('lets close commands reach a sheet covering the peek, and renders headless regions bare', () => {
  const onClose = vi.fn()
  const view = render(<Peek guard={() => () => {}}>
    <Sheet open title="Inner" closeLabel="Back" onClose={onClose} />
  </Peek>)
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  closeTopModal(document)
  expect(onClose).toHaveBeenCalledTimes(2)
  view.rerender(<Peek guard={() => () => {}}>
    <Modal open headless placement="end" title="Bare" onClose={() => {}}><span>Own chrome</span></Modal>
  </Peek>)
  expect(screen.getByRole('region', { name: 'Bare' }).textContent).toBe('Own chrome')
})

it('waits for the peek body before mounting its sheet', () => {
  render(<SidePeekContext.Provider value={{ body: null, guard: () => () => {} }}>
    <Sheet open title="Early" closeLabel="Back" onClose={() => {}} />
  </SidePeekContext.Provider>)
  expect(screen.queryByRole('region')).toBeNull()
})
