import { describe, expect, it, vi } from 'vitest'
import { TypingHold } from '../src/client/typing-hold.ts'

const paused = (pinned: boolean) => ({ kind: 'paused', by: pinned ? 'manual' : 'mouse', pinned, since: 1 } as const)

function setup() {
  const pin = vi.fn<(pinned: boolean) => void>()
  return { pin, hold: new TypingHold({ pin }) }
}

describe('typing hold', () => {
  it('pauses once when the person writes while the agent works and resumes after sending', () => {
    const { hold, pin } = setup()
    hold.setState({ kind: 'working' })
    hold.typing()
    hold.typing()
    hold.setState({ kind: 'working', step: { label: 'late report' } })
    expect(hold.active).toBe(true)
    hold.setState(paused(true))
    hold.typing()
    expect(pin.mock.calls).toEqual([[true]])
    hold.done()
    hold.done()
    expect(pin.mock.calls).toEqual([[true], [false]])
  })

  it('keeps a passing pause from ending while the person writes', () => {
    const { hold, pin } = setup()
    hold.setState(paused(false))
    hold.typing()
    hold.setState(paused(true))
    hold.done()
    expect(pin.mock.calls).toEqual([[true], [false]])
  })

  it('never ends a pause the person asked for', () => {
    const { hold, pin } = setup()
    hold.setState(paused(true))
    hold.typing()
    hold.done()
    expect(pin).not.toHaveBeenCalled()

    hold.setState({ kind: 'working' })
    hold.typing()
    hold.keepPaused()
    hold.done()
    expect(pin.mock.calls).toEqual([[true]])
  })

  it('does nothing outside a run and forgets the hold when the run ends or goes on for another reason', () => {
    const { hold, pin } = setup()
    for (const state of [
      { kind: 'idle' }, { kind: 'ready' }, { kind: 'review', approval: 'a-1' }, { kind: 'finished', outcome: 'done' },
    ] as const) {
      hold.setState(state)
      hold.typing()
      hold.done()
    }
    expect(pin).not.toHaveBeenCalled()

    hold.setState({ kind: 'working' })
    hold.typing()
    hold.setState({ kind: 'finished', outcome: 'stopped' })
    hold.done()
    hold.setState({ kind: 'working' })
    hold.typing()
    hold.setState(paused(true))
    hold.setState({ kind: 'working' })
    expect(hold.active).toBe(false)
    hold.done()
    expect(pin.mock.calls).toEqual([[true], [true]])
  })
})
