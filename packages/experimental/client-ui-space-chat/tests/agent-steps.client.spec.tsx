// @vitest-environment jsdom
/** The working line follows the activity projection and shows task titles only. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { AgentSteps, type ChatActivityPort, type ChatAgentActivity } from '../src/chat/AgentSteps.tsx'

afterEach(() => { cleanup(); vi.useRealTimers() })

const STEP_POLL_MS = 4000

function show(activity: ChatActivityPort | undefined, ids = ['a1']) {
  render(<AgentSteps activity={activity} intervalMs={STEP_POLL_MS} residentIds={ids}>
    {steps => <p data-testid="out">{[...steps].map(([id, title]) => `${id}:${title}`).join('|')}</p>}
  </AgentSteps>)
}

describe('agent steps', () => {
  it('lists the task of each working agent in the conversation and refreshes while mounted', async () => {
    vi.useFakeTimers()
    const first: readonly ChatAgentActivity[] = [
      { residentId: 'a1', state: 'working', task: { title: 'Check totals' } },
      { residentId: 'a2', state: 'working', task: { title: 'Elsewhere' } },
      { residentId: 'a3', state: 'idle' },
    ]
    const second: readonly ChatAgentActivity[] = [{ residentId: 'a1', state: 'working', task: { title: 'Write summary' } }]
    const agentActivity = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: first })
      .mockResolvedValueOnce({ ok: false, error: { code: 'x', message: 'down' } })
      .mockResolvedValueOnce({ ok: true, value: second })
    show({ agentActivity }, ['a1', 'a3'])
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByTestId('out').textContent).toBe('a1:Check totals')
    await act(async () => { await vi.advanceTimersByTimeAsync(STEP_POLL_MS) })
    expect(screen.getByTestId('out').textContent).toBe('a1:Check totals')
    await act(async () => { await vi.advanceTimersByTimeAsync(STEP_POLL_MS) })
    expect(screen.getByTestId('out').textContent).toBe('a1:Write summary')
  })

  it('shows no step without the projection, after a thrown read, or once unmounted', async () => {
    vi.useFakeTimers()
    show(undefined)
    expect(screen.getByTestId('out').textContent).toBe('')
    cleanup()
    const agentActivity = vi.fn().mockRejectedValue(new Error('offline'))
    show({ agentActivity })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByTestId('out').textContent).toBe('')
    cleanup()
    await act(async () => { await vi.advanceTimersByTimeAsync(STEP_POLL_MS * 3) })
    expect(agentActivity).toHaveBeenCalledTimes(1)
  })

  it('ignores a read that finishes after the conversation stopped needing it', async () => {
    vi.useFakeTimers()
    let finish: (value: { ok: true; value: readonly ChatAgentActivity[] }) => void = () => undefined
    const agentActivity = vi.fn(() => new Promise<{ ok: true; value: readonly ChatAgentActivity[] }>((resolve) => { finish = resolve }))
    show({ agentActivity })
    cleanup()
    await act(async () => { finish({ ok: true, value: [{ residentId: 'a1', state: 'working', task: { title: 'Late' } }] }); await vi.advanceTimersByTimeAsync(STEP_POLL_MS * 2) })
    expect(agentActivity).toHaveBeenCalledTimes(1)
  })

  it('ignores a read that fails after the conversation stopped needing it', async () => {
    vi.useFakeTimers()
    let fail: (reason: Error) => void = () => undefined
    const agentActivity = vi.fn(() => new Promise<never>((_resolve, reject) => { fail = reject }))
    show({ agentActivity })
    cleanup()
    await act(async () => { fail(new Error('late')); await vi.advanceTimersByTimeAsync(STEP_POLL_MS * 2) })
    expect(agentActivity).toHaveBeenCalledTimes(1)
  })
})
