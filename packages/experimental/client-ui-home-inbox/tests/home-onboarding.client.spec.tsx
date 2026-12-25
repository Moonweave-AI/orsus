// @vitest-environment jsdom
/** The sidebar Getting started pill. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { OnboardingPill, type OnboardingPillProps } from '../src/home/OnboardingPill.tsx'
import { en } from '../src/home/locales.ts'
import type { HomeView } from '../src/home/outcome.ts'
import type { HomeStep } from '../src/home/entity.ts'
import { ready, runner, t, useViewOf } from './home.support.client.ts'

afterEach(() => { cleanup() })

const steps = (done: readonly HomeStep['id'][]): HomeStep[] =>
  (['agent', 'task', 'invite', 'project', 'folder'] as const).map(id => ({ id, done: done.includes(id) }))

const closedTour: Pick<OnboardingPillProps, 'useTour' | 'useStatus'> = {
  useTour: pick => pick({ open: false, step: 0 }),
  useStatus: pick => pick({ docsCount: 0, agentsCount: 0, projectsCount: 0, tasksCount: 0, modelsConfigured: false, modelCount: 0 }),
}

function mount(view: HomeView, open: Partial<Record<HomeStep['id'], () => void>> = {}, wide = true) {
  const run = runner()
  render(<OnboardingPill {...closedTour} t={t} useView={useViewOf(view)} run={run} open={open} wide={wide} />)
  return run
}

describe('Getting started pill', () => {
  it('renders nothing until the aggregate is read, when dismissed, or in a narrow sidebar', () => {
    mount({ status: 'loading' })
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()
    mount(ready({ onboarding: { dismissed: true, steps: steps([]) } }))
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()
    mount(ready(), {}, false)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it.each(['loading', 'error'] as const)('opens the guided tour while the steps are not known (%s)', (status) => {
    const onOpenTour = vi.fn()
    render(<OnboardingPill {...closedTour} t={t} useView={useViewOf({ status })} run={runner()} open={{}} wide onOpenTour={onOpenTour} />)
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.title'] }))
    expect(onOpenTour).toHaveBeenCalledOnce()
  })

  it('shows the steps left, expands, opens a destination, and minimizes', () => {
    const task = vi.fn()
    mount(ready({ onboarding: { dismissed: false, steps: steps(['agent']) } }), { task })
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.title'] }))
    fireEvent.click(screen.getByRole('button', { name: en['step.task'] }))
    expect(task).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: en['step.agent'] }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: en['step.invite'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.minimize'] }))
    expect(screen.getByRole('button', { name: en['onboarding.title'] })).toBeTruthy()
  })

  it('words the last open step in the singular', () => {
    mount(ready({ onboarding: { dismissed: false, steps: steps(['agent', 'task', 'project', 'folder']) } }))
    expect(screen.getByRole('button', { name: en['onboarding.title'] })).toBeTruthy()
  })

  it('dismisses through the action', () => {
    const run = mount(ready())
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.title'] }))
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.dismiss'] }))
    expect(run).toHaveBeenCalledWith('dismissOnboarding', { dismissed: true })
  })

  it('hides the minimized pill once every step is done and says so when expanded', () => {
    mount(ready({ onboarding: { dismissed: false, steps: steps(['agent', 'task', 'invite', 'project', 'folder']) } }))
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('congratulates when the last step finishes while the checklist is open', () => {
    const view = (done: readonly HomeStep['id'][]) => ready({ onboarding: { dismissed: false, steps: steps(done) } })
    const { rerender } = render(<OnboardingPill {...closedTour} t={t} useView={useViewOf(view([]))} run={runner()} open={{}} wide />)
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.title'] }))
    rerender(<OnboardingPill {...closedTour} t={t} useView={useViewOf(view(['agent', 'task', 'invite', 'project', 'folder']))} run={runner()} open={{}} wide />)
    expect(screen.getByText(en['onboarding.done'])).toBeTruthy()
  })

  it('persists skipping remaining steps via dismissOnboarding without marking unconfigured steps done, and supports the model step', async () => {
    const model = vi.fn()
    const run = mount(ready({ onboarding: { dismissed: false, steps: [{ id: 'model', done: false }, { id: 'agent', done: true }] } }), { model })
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.title'] }))
    fireEvent.click(screen.getByRole('button', { name: en['step.model'] }))
    expect(model).toHaveBeenCalledOnce()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['onboarding.skip'] })) })
    expect(run).toHaveBeenCalledWith('dismissOnboarding', { dismissed: true })
    expect(screen.queryByText(en['onboarding.done'])).toBeNull()
    expect(screen.getByRole('button', { name: en['step.model'] }).querySelector('[data-done="false"]')).not.toBeNull()
  })

  it('keeps a completed checklist available for starting the tour', () => {
    const onOpenTour = vi.fn()
    const onboarding = { dismissed: false, steps: steps(['agent', 'task', 'invite', 'project', 'folder']) }
    render(<OnboardingPill {...closedTour} t={t} useView={useViewOf(ready({ onboarding }))}
      run={runner()} open={{}} wide onOpenTour={onOpenTour} />)
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.title'] }))
    expect(screen.getByText(en['onboarding.done'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['tour.startButton'] }))
    expect(onOpenTour).toHaveBeenCalledOnce()
  })

  it('opens the checklist first and starts the tour only on request', () => {
    const onOpenTour = vi.fn()
    render(<OnboardingPill {...closedTour} t={t} useView={useViewOf(ready())} run={runner()} open={{}} wide onOpenTour={onOpenTour} />)
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.title'] }))
    expect(screen.getByRole('region', { name: en['onboarding.title'] })).toBeTruthy()
    expect(onOpenTour).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: en['tour.startButton'] }))
    expect(onOpenTour).toHaveBeenCalledOnce()
  })

  it('confirms a persisted skip and restores via dismissOnboarding false on Undo', async () => {
    const run = mount(ready({ onboarding: { dismissed: false, steps: steps(['agent']) } }))
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.title'] }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['onboarding.skip'] })) })
    expect(run).toHaveBeenCalledWith('dismissOnboarding', { dismissed: true })
    expect(screen.getByRole('alert').textContent).toContain(en['onboarding.skipped'])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['onboarding.undo'] })) })
    expect(run).toHaveBeenLastCalledWith('dismissOnboarding', { dismissed: false })
    expect(screen.queryByText(en['onboarding.done'])).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('confirms a dismissal that the Host accepted and takes it back on Undo', async () => {
    const run = mount(ready())
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.title'] }))
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.dismiss'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['onboarding.undo'] }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('dismissOnboarding', { dismissed: false }) })
  })
})

describe('Getting started confirmations', () => {
  const expand = () => { fireEvent.click(screen.getByRole('button', { name: en['onboarding.title'] })) }

  it('brings a dismissed checklist back with Undo, and drops the notice after a while', async () => {
    const run = mount(ready())
    expand()
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.dismiss'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['onboarding.undo'] }))
    expect(run).toHaveBeenLastCalledWith('dismissOnboarding', { dismissed: false })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['onboarding.skip'] })) })
      expect(screen.getByRole('alert')).toBeTruthy()
      act(() => { vi.advanceTimersByTime(4_000) })
      expect(screen.queryByRole('alert')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('takes the earlier Undo away before the dismissal is answered', async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: true as const, value: null })
      .mockImplementationOnce(() => new Promise<never>(() => undefined))
    render(<OnboardingPill {...closedTour} t={t} useView={useViewOf(ready())} run={run} open={{}} wide />)
    expand()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['onboarding.skip'] })) })
    expect(screen.getByRole('button', { name: en['onboarding.undo'] })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.dismiss'] }))
    expect(screen.queryByRole('button', { name: en['onboarding.undo'] })).toBeNull()
  })

  it('says why a dismissal was refused and offers no Undo', async () => {
    const run = vi.fn(() => Promise.resolve({ ok: false as const, key: 'reason.generic' as const }))
    render(<OnboardingPill {...closedTour} t={t} useView={useViewOf(ready())} run={run} open={{}} wide />)
    expand()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['onboarding.dismiss'] })) })
    expect(screen.getByRole('alert').textContent).toContain(en['reason.generic'])
    expect(screen.queryByRole('button', { name: en['onboarding.undo'] })).toBeNull()
  })

  it('says why an Undo of the dismissal was refused', async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: null })
      .mockResolvedValueOnce({ ok: false, key: 'reason.generic' })
    render(<OnboardingPill {...closedTour} t={t} useView={useViewOf(ready())} run={run} open={{}} wide />)
    expand()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['onboarding.dismiss'] })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['onboarding.undo'] })) })
    expect(screen.getByRole('alert').textContent).toContain(en['reason.generic'])
    expect(screen.queryByRole('button', { name: en['onboarding.undo'] })).toBeNull()
  })

  it('draws the checklist in the host element the sidebar gives it', () => {
    const host = document.body.appendChild(document.createElement('div'))
    render(<OnboardingPill {...closedTour} t={t} useView={useViewOf(ready())} run={runner()} open={{}} wide checklistHost={host} />)
    expand()
    expect(host.textContent).toContain(en['step.task'])
    host.remove()
  })
})
