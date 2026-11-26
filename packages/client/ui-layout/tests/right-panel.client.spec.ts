import { expect, it, vi } from 'vitest'
import { RightPanelCoordinator } from '../src/client/right-panel.ts'

it('admits one panel after the holder agrees to close', () => {
  const panel = new RightPanelCoordinator()
  expect(panel.holder()).toBeUndefined()
  const closeDock = vi.fn((): boolean => { release?.(); return true })
  const release: (() => void) | undefined = panel.claim('dock', closeDock)
  const releaseSheet = panel.claim('sheet', () => true)
  expect(closeDock).toHaveBeenCalledOnce()
  expect(panel.holder()).toBe('sheet')
  release?.()
  expect(panel.holder()).toBe('sheet')
  releaseSheet?.()
  expect(panel.holder()).toBeUndefined()
})

it('replaces a holder that closes without releasing itself', () => {
  const panel = new RightPanelCoordinator()
  panel.claim('dock', () => true)
  expect(panel.claim('peek', () => true)).toBeDefined()
  expect(panel.holder()).toBe('peek')
})

it('aborts the new opener when the holder refuses or fails to close', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const panel = new RightPanelCoordinator()
    const failure = new Error('broken close')
    let broken = false
    panel.claim('sheet', () => {
      if (broken) throw failure
      return false
    })
    expect(panel.claim('peek', () => true)).toBeUndefined()
    broken = true
    expect(panel.claim('peek', () => true)).toBeUndefined()
    expect(error).toHaveBeenCalledWith('Right panel (sheet) failed to close', failure)
    expect(panel.holder()).toBe('sheet')
  } finally {
    error.mockRestore()
  }
})

it('refuses claims made while the holder is being dismissed', () => {
  const panel = new RightPanelCoordinator()
  let nested: unknown = 'unset'
  const releaseFirst: (() => void) | undefined = panel.claim('sheet', (): boolean => {
    nested = panel.claim('dock', () => true)
    releaseFirst?.()
    return true
  })
  expect(panel.claim('peek', () => true)).toBeDefined()
  expect(nested).toBeUndefined()

  const other = new RightPanelCoordinator()
  const release: (() => void) | undefined = other.claim('sheet', (): boolean => {
    release?.()
    // The slot is free again here, but the dismissal in progress still blocks a claim.
    expect(other.claim('dock', () => true)).toBeUndefined()
    return true
  })
  expect(other.claim('peek', () => true)).toBeDefined()
  expect(other.holder()).toBe('peek')
})
