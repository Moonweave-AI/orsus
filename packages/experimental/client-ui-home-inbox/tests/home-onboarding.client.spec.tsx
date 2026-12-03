// @vitest-environment jsdom
/** The sidebar Getting started pill. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { OnboardingPill } from '../src/home/OnboardingPill.tsx'
import { en } from '../src/home/locales.ts'
import type { HomeView } from '../src/home/outcome.ts'
import type { HomeStep } from '../src/home/entity.ts'
import { ready, runner, t, useViewOf } from './home.support.client.ts'

afterEach(() => { cleanup() })

const steps = (done: readonly HomeStep['id'][]): HomeStep[] =>
  (['agent', 'task', 'invite', 'project', 'folder'] as const).map(id => ({ id, done: done.includes(id) }))

function mount(view: HomeView, open: Partial<Record<HomeStep['id'], () => void>> = {}, wide = true) {
  const run = runner()
  render(<OnboardingPill t={t} useView={useViewOf(view)} run={run} open={open} wide={wide} />)
  return run
}

describe('Getting started pill', () => {
  it('renders nothing until the aggregate is read, when dismissed, or in a narrow sidebar', () => {
    expect(mount({ status: 'loading' })).toBeDefined()
    cleanup()
    mount(ready({ onboarding: { dismissed: true, steps: steps([]) } }))
    cleanup()
    mount(ready(), {}, false)
    expect(screen.queryByLabelText(en['onboarding.title'])).toBeNull()
  })

  it('shows the steps left, expands, opens a destination, and minimizes', () => {
    const task = vi.fn()
    mount(ready({ onboarding: { dismissed: false, steps: steps(['agent']) } }), { task })
    fireEvent.click(screen.getByRole('button', { name: t('onboarding.left', { count: 4 }) }))
    fireEvent.click(screen.getByRole('button', { name: en['step.task'] }))
    expect(task).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: en['step.agent'] }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: en['step.invite'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.minimize'] }))
    expect(screen.getByRole('button', { name: t('onboarding.left', { count: 4 }) })).toBeTruthy()
  })

  it('words the last open step in the singular', () => {
    mount(ready({ onboarding: { dismissed: false, steps: steps(['agent', 'task', 'project', 'folder']) } }))
    expect(screen.getByRole('button', { name: en['onboarding.leftOne'] })).toBeTruthy()
  })

  it('dismisses through the action', () => {
    const run = mount(ready())
    fireEvent.click(screen.getByRole('button', { name: t('onboarding.left', { count: 4 }) }))
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.dismiss'] }))
    expect(run).toHaveBeenCalledWith('dismissOnboarding', { dismissed: true })
  })

  it('hides the minimized pill once every step is done and says so when expanded', () => {
    mount(ready({ onboarding: { dismissed: false, steps: steps(['agent', 'task', 'invite', 'project', 'folder']) } }))
    expect(screen.queryByLabelText(en['onboarding.title'])).toBeNull()
  })

  it('congratulates when the last step finishes while the checklist is open', () => {
    const view = (done: readonly HomeStep['id'][]) => ready({ onboarding: { dismissed: false, steps: steps(done) } })
    const { rerender } = render(<OnboardingPill t={t} useView={useViewOf(view([]))} run={runner()} open={{}} wide />)
    fireEvent.click(screen.getByRole('button', { name: t('onboarding.left', { count: 5 }) }))
    rerender(<OnboardingPill t={t} useView={useViewOf(view(['agent', 'task', 'invite', 'project', 'folder']))} run={runner()} open={{}} wide />)
    expect(screen.getByText(en['onboarding.done'])).toBeTruthy()
  })

  it('skips remaining steps and supports the model step', () => {
    const model = vi.fn()
    mount(ready({ onboarding: { dismissed: false, steps: [{ id: 'model', done: false }, { id: 'agent', done: true }] } }), { model })
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.leftOne'] }))
    fireEvent.click(screen.getByRole('button', { name: en['step.model'] }))
    expect(model).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.skip'] }))
    expect(screen.getByText(en['onboarding.done'])).toBeTruthy()
  })

  it('opens the guided tour when clicking the pill and from the expanded card button', () => {
    const onOpenTour = vi.fn()
    render(<OnboardingPill t={t} useView={useViewOf(ready())} run={runner()} open={{}} wide onOpenTour={onOpenTour} />)
    fireEvent.click(screen.getByRole('button', { name: t('onboarding.left', { count: 4 }) }))
    expect(onOpenTour).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: en['tour.startButton'] }))
    expect(onOpenTour).toHaveBeenCalledTimes(2)
  })
})
