// @vitest-environment jsdom
/** Trailing-edge sheets under the one-right-panel coordinator and inside a side peek. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { StrictMode, useEffect, useRef, useState, type ReactNode } from 'react'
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

it('lends no scope when no dialog encloses the sheet', () => {
  function Loose() {
    const [body, setBody] = useState<HTMLDivElement | null>(null)
    return <>
      <div ref={setBody} />
      <SidePeekContext.Provider value={{ body, guard: () => () => {} }}>
        <Sheet open title="Loose" closeLabel="Back" shortcutModal="loose" onClose={() => {}} />
      </SidePeekContext.Provider>
    </>
  }
  render(<Loose />)
  expect(screen.getByRole('region', { name: 'Loose' }).getAttribute('data-shortcut-modal')).toBe('loose')
})

it('waits for the peek body before mounting its sheet', () => {
  render(<SidePeekContext.Provider value={{ body: null, guard: () => () => {} }}>
    <Sheet open title="Early" closeLabel="Back" onClose={() => {}} />
  </SidePeekContext.Provider>)
  expect(screen.queryByRole('region')).toBeNull()
})

const escape = () => { fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' }) }

/** An initially open sheet whose close command records itself and may refuse. */
function Draft({ name, log, locked, children }: {
  name: string
  log: string[]
  locked?: () => boolean
  children?: ReactNode
}) {
  const [shown, setShown] = useState(true)
  return <Sheet open={shown} title={name} closeLabel={`Close ${name}`}
    onClose={() => { log.push(name); if (locked?.() !== true) setShown(false) }}>{children}</Sheet>
}

it('asks a nested sheet before replacing its parent, and keeps both when it refuses', async () => {
  const { host } = slot()
  render(<RightPanelContext.Provider value={host}>
    <Owned name="parent"><Owned name="child" locked /></Owned>
    <Owned name="other" />
  </RightPanelContext.Provider>)
  await open('parent')
  await open('child')
  await open('other')
  expect(names()).toEqual(['parent', 'child'])
})

it('asks descendants deepest first, also when all of them mount in one commit', async () => {
  const { host } = slot()
  const log: string[] = []
  let locked = true
  render(<StrictMode><RightPanelContext.Provider value={host}>
    <Draft name="parent" log={log}>
      <Draft name="child" log={log} locked={() => locked}><Draft name="grandchild" log={log} /></Draft>
    </Draft>
    <Owned name="other" />
  </RightPanelContext.Provider></StrictMode>)
  expect(names()).toEqual(['parent', 'child', 'grandchild'])
  await open('other')
  expect(log).toEqual(['grandchild', 'child'])
  expect(names()).toEqual(['parent', 'child'])
  log.length = 0
  locked = false
  await open('other')
  expect(log).toEqual(['child', 'parent'])
  expect(names()).toEqual(['other'])
})

it('gives Escape and the foreground to a child mounted in the same commit as its parent', () => {
  const log: string[] = []
  render(<Draft name="parent" log={log}><Draft name="child" log={log} /></Draft>)
  expect(names()).toEqual(['parent', 'child'])
  escape()
  expect(log).toEqual(['child'])
  escape()
  expect(log).toEqual(['child', 'parent'])
})

it('guards a peek through its outermost dialogs only, whatever order effects run in', () => {
  const log: string[] = []
  const guards = new Set<() => boolean>()
  const guard = (close: () => boolean) => { guards.add(close); return () => { guards.delete(close) } }
  render(<Peek guard={guard}><Draft name="parent" log={log}><Draft name="child" log={log} locked={() => true} /></Draft></Peek>)
  expect(guards.size).toBe(1)
  expect(screen.getAllByRole('region').map(region => region.getAttribute('aria-label'))).toEqual(['parent', 'child'])
  let closed: boolean | undefined
  act(() => { closed = [...guards][0]!() })
  expect(closed).toBe(false)
  expect(log).toEqual(['child'])
  escape()
  expect(log).toEqual(['child', 'child'])
})

it('guards a centred dialog opened in a peek and keeps its own sheets out of the peek', () => {
  const guards: (() => boolean)[] = []
  const { unmount } = render(<Peek guard={(close) => { guards.push(close); return () => {} }}>
    <Modal open title="Confirm" closeLabel="Close" onClose={() => {}}>
      <Sheet open title="Detail" closeLabel="Close detail" onClose={() => {}} />
    </Modal>
  </Peek>)
  expect(screen.queryByRole('region')).toBeNull()
  expect(names()).toEqual(['Peek', 'Confirm', 'Detail'])
  let closed: boolean | undefined
  act(() => { closed = guards.at(-1)!() })
  expect(closed).toBe(false)
  unmount()
})

it('names only dialogs the trail saw as a parent', () => {
  const register = vi.fn<DialogTrail['register']>(() => () => {})
  const trail: DialogTrail = { register, rename: vi.fn(), renderTrail: (_id, heading) => heading ?? null }
  render(<DialogTrailContext.Provider value={trail}><Peek guard={() => () => {}}>
    <Sheet open title="Inline" closeLabel="Back" onClose={() => {}}>
      <Modal open title="Confirm" closeLabel="Close" onClose={() => {}} />
    </Sheet>
  </Peek></DialogTrailContext.Provider>)
  expect(register).toHaveBeenCalledOnce()
  expect(register.mock.calls[0]![3]).toBeUndefined()
})

it('lends the topmost inline sheet\'s shortcut scope to the peek dialog', () => {
  const tree = (outer: string | undefined, inner: boolean, shown = true) => <Peek guard={() => () => {}}>
    {shown && <Sheet open title="Outer" closeLabel="Back" {...(outer === undefined ? {} : { shortcutModal: outer })} onClose={() => {}}>
      {inner && <Sheet open title="Inner" closeLabel="Back" shortcutModal="inner" onClose={() => {}} />}
    </Sheet>}
  </Peek>
  const view = render(tree('outer', false))
  const scope = () => screen.getByRole('dialog', { name: 'Peek' }).getAttribute('data-shortcut-modal')
  expect(scope()).toBe('outer')
  view.rerender(tree('outer', true))
  expect(scope()).toBe('inner')
  view.rerender(tree('renamed', true))
  expect(scope()).toBe('inner')
  view.rerender(tree('renamed', false))
  expect(scope()).toBe('renamed')
  view.rerender(tree(undefined, false))
  expect(scope()).toBeNull()
  view.rerender(tree('outer', true))
  view.rerender(tree('outer', true, false))
  expect(scope()).toBeNull()
})

it('has its content mounted when the opener\'s effect for the same commit runs', async () => {
  const { host } = slot()
  const seen: boolean[] = []
  function Opener() {
    const [shown, setShown] = useState(false)
    const field = useRef<HTMLInputElement>(null)
    useEffect(() => { if (shown) seen.push(field.current !== null) }, [shown])
    return <>
      <button type="button" onClick={() => { setShown(true) }}>Open field</button>
      <Sheet open={shown} title="Field" closeLabel="Close" onClose={() => { setShown(false) }}><input ref={field} /></Sheet>
    </>
  }
  render(<RightPanelContext.Provider value={host}><Opener /></RightPanelContext.Provider>)
  await open('field')
  expect(seen).toEqual([true])
})

it('keeps sheets mounted together exclusive', async () => {
  const { host } = slot()
  const log: string[] = []
  render(<RightPanelContext.Provider value={host}><Draft name="first" log={log} /><Draft name="second" log={log} /></RightPanelContext.Provider>)
  await act(async () => {})
  expect(names()).toEqual(['second'])
  expect(log).toEqual(['first'])
})

it('stays hidden when the host refuses although it looked free', () => {
  const onClose = vi.fn()
  render(<RightPanelContext.Provider value={{ occupied: () => false, claim: () => undefined }}>
    <Sheet open title="Refused" closeLabel="Close" onClose={onClose} />
  </RightPanelContext.Provider>)
  expect(names()).toEqual([])
  expect(onClose).toHaveBeenCalled()
})

it('declares the in-peek sheet rules once, outside the narrow-window query', () => {
  const sheet = readFileSync(join(import.meta.dirname, '../src/Modal.module.css'), 'utf8')
  expect(sheet.match(/^\.inline \{/gm)).toHaveLength(1)
  // Sheets share the one dialog scrim, so no placement may tint or blur its own mask.
  expect(sheet.match(/^\.mask \{/gm)).toHaveLength(1)
  expect(sheet).not.toMatch(/\.mask::(before|after)/)
  expect(sheet).not.toMatch(/\[data-placement='end'\] \.mask/)
})

it('hides the dialog trail by default on headless modals and shows it only when showTrail is true', () => {
  const trail: DialogTrail = {
    register: vi.fn(() => () => {}),
    rename: vi.fn(),
    renderTrail: () => <nav data-testid="trail">Back</nav>,
  }
  const { rerender } = render(
    <DialogTrailContext.Provider value={trail}>
      <Modal open headless title="Headless" onClose={() => {}}><span>Body</span></Modal>
    </DialogTrailContext.Provider>,
  )
  expect(screen.queryByTestId('trail')).toBeNull()
  rerender(
    <DialogTrailContext.Provider value={trail}>
      <Modal open headless showTrail title="Headless" onClose={() => {}}><span>Body</span></Modal>
    </DialogTrailContext.Provider>,
  )
  expect(screen.getByTestId('trail')).toBeTruthy()
})
