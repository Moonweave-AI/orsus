// @vitest-environment jsdom
/* oxlint-disable typescript/unbound-method -- fake controller methods are vi.fn() spies */
/** The Org & agents page: views, filters, opening peeks, assigning, and creating an agent. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Org } from '../src/client/Org.tsx'
import { applied, controller, model, t, useModelOf } from './support.client.tsx'
import type { OrgModel } from '../src/client/controller.ts'

afterEach(cleanup)
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { clearTimeout(id) })
  Object.defineProperty(Element.prototype, 'setPointerCapture', { value: () => undefined, configurable: true })
})

const page = (value: OrgModel = model, commands = controller(), openPeek = vi.fn()) => ({
  commands, openPeek, ...render(<Org t={t} useModel={useModelOf(value)} commands={commands} openPeek={openPeek} />),
})

/** Opens the Assign menu that shares an ancestor with the vacant Release captain card. */
function assignVacant(): void {
  let node: HTMLElement | null = screen.getByRole('button', { name: 'Release captain · Vacant' })
  while (node !== null && within(node).queryAllByRole('button', { name: 'Assign' }).length === 0) node = node.parentElement
  fireEvent.click(within(node!).getAllByRole('button', { name: 'Assign' })[0]!)
}

describe('Org', () => {
  it('opens the peek of an owner, a holder, a vacant role, and an unassigned person from the chart', () => {
    const { openPeek } = page()
    fireEvent.click(screen.getByRole('button', { name: /^Yuki Lin/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Scout, Researcher' }))
    fireEvent.click(screen.getByRole('button', { name: 'Release captain · Vacant' }))
    fireEvent.click(screen.getByRole('button', { name: 'Relay' }))
    expect(openPeek.mock.calls.map((call: readonly unknown[]) => call[0])).toEqual(['yuki', 'scout', 'role:r-release', 'relay'])
  })

  it('opens peeks from the role table and the roster, including a retired agent', () => {
    const { openPeek } = page()
    fireEvent.click(screen.getByRole('button', { name: 'Roles' }))
    fireEvent.click(screen.getByRole('button', { name: 'Designer' }))
    fireEvent.click(screen.getByRole('button', { name: 'Release captain' }))
    fireEvent.click(screen.getByRole('button', { name: 'Roster' }))
    fireEvent.click(screen.getByRole('button', { name: /^Ming/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Pixel/ }))
    expect(openPeek.mock.calls.map((call: readonly unknown[]) => call[0])).toEqual(['ming', 'role:r-release', 'ming', 'pixel'])
  })

  it('shows the graph and activity views and hides the filters on the log', async () => {
    const commands = controller()
    page(model, commands)
    fireEvent.click(screen.getByRole('button', { name: 'Graph' }))
    expect(screen.getByRole('group', { name: 'Org relationship graph' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
    await waitFor(() => { expect(commands.activity).toHaveBeenCalled() })
    expect(screen.queryByLabelText('Search')).toBeNull()
    expect(screen.queryByRole('button', { name: 'All teams' })).toBeNull()
  })

  it('assigns a vacant role from the chart menu and reports the result', async () => {
    const commands = controller()
    page(model, commands)
    assignVacant()
    fireEvent.click(await screen.findByRole('menuitem', { name: /Relay/ }))
    await waitFor(() => { expect(commands.assign).toHaveBeenCalledWith('r-release', 'relay') })
    expect(await screen.findByText('Role assigned')).toBeTruthy()
  })

  it('creates an agent from the New menu', async () => {
    const commands = controller()
    page(model, commands)
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Agent' }))
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Echo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => { expect(commands.createAgent).toHaveBeenCalledWith(expect.objectContaining({ name: 'Echo', model: 'p/sonnet' })) })
    expect(await screen.findByText('Echo created')).toBeTruthy()
  })

  it('shows loading, error, empty, and offline states', () => {
    const commands = controller()
    page({ ...model, status: 'loading' }, commands)
    expect(screen.getByLabelText('Loading the org')).toBeTruthy()
    cleanup()
    page({ ...model, status: 'error' }, commands)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(commands.reload).toHaveBeenCalled()
    cleanup()
    page({ ...model, people: [], teams: [], roles: [] })
    expect(screen.getByText('No teams or agents yet')).toBeTruthy()
    cleanup()
    page({ ...model, online: false })
    expect(screen.getByRole('status').textContent).toContain('offline')
  })

  it('filters by team, kind, and text, and clears them', () => {
    page()
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'zzz' } })
    expect(screen.getByText('No matches')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    fireEvent.click(screen.getByRole('button', { name: 'All teams' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Growth' }))
    expect(screen.queryByText('Designer')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Everyone' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Agents' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.getByText('Designer')).toBeTruthy()
  })

  it('reports a refused assignment', async () => {
    const commands = controller({ assign: vi.fn(async () => ({ ok: false, key: 'reason.pending' })) })
    page(model, commands)
    assignVacant()
    fireEvent.click(await screen.findByRole('menuitem', { name: /Relay/ }))
    expect(await screen.findByText('Sent to the Inbox for approval. It applies once approved.')).toBeTruthy()
    expect(applied.ok).toBe(true)
  })

  it('moves focus between chart cards with the arrow keys by their position', () => {
    page()
    const cards = [...document.querySelectorAll<HTMLElement>('[data-nav]')]
    const place = (el: HTMLElement, left: number, top: number): void => {
      const box = { left, top, width: 100, height: 40, right: left + 100, bottom: top + 40, x: left, y: top }
      el.getBoundingClientRect = () => ({ ...box, toJSON: () => ({}) })
    }
    cards.forEach((el, index) => { place(el, (index % 3) * 200, Math.floor(index / 3) * 100) })
    const [first, second] = cards
    first!.focus()
    fireEvent.keyDown(first!, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(second)
    fireEvent.keyDown(second!, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(cards[3])
    fireEvent.keyDown(cards[3]!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first!, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first!, { key: 'a' })
    document.body.focus()
    fireEvent.keyDown(document.body.querySelector('[data-nav]')!, { key: 'ArrowRight' })
  })

  it('resets the team filter from its menu and offers undo on the toast of an assignment', async () => {
    const undo = vi.fn(async () => applied)
    const commands = controller({ assign: vi.fn(async () => ({ ok: true, value: null, undo })) })
    page(model, commands)
    fireEvent.click(screen.getByRole('button', { name: 'All teams' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Growth' }))
    fireEvent.click(screen.getByRole('button', { name: 'Growth' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'All teams' }))
    expect(screen.getByRole('button', { name: 'All teams' })).toBeTruthy()
    assignVacant()
    fireEvent.click((await screen.findAllByRole('menuitem'))[0]!)
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => { expect(undo).toHaveBeenCalled() })
    expect(await screen.findByText('Undone')).toBeTruthy()
  })
})
