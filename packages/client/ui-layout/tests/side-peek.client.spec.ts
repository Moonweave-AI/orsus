import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import { expect, it, vi } from 'vitest'
import type { Crumb } from '../src/client/breadcrumbs.ts'
import { RightPanelCoordinator } from '../src/client/right-panel.ts'
import { SidePeekController, type PeekDefinition, type PeekId, type PeekKind } from '../src/client/side-peek.ts'

const task = 'task' as PeekKind
const goal = 'goal' as PeekKind
const target = (kind: PeekKind, id: string) => ({ kind, id: id as PeekId })

function bench() {
  const rightPanel = new RightPanelCoordinator()
  const bodies = new Set<PeekKind>([task, goal])
  const peek = new SidePeekController(rightPanel, kind => bodies.has(kind))
  const sources = new Map<string, ReturnType<typeof createSnapshotStore<readonly Crumb[]>>>()
  const source = (id: string) => {
    let found = sources.get(id)
    if (found === undefined) {
      found = createSnapshotStore<readonly Crumb[]>([{ id, label: id }])
      sources.set(id, found)
    }
    return found
  }
  const expand = vi.fn<PeekDefinition['expand']>()
  const definition: PeekDefinition = { crumbs: source, expand }
  const disposeTask = peek.register(task, definition)
  peek.register(goal, definition)
  return { rightPanel, peek, bodies, source, expand, disposeTask }
}

const shown = (peek: SidePeekController) => {
  const view = peek.view.getSnapshot()
  return [view.depth, view.target?.id, view.crumbs.map(crumb => crumb.label)]
}

it('stacks targets without consecutive duplicates and walks back to closed', () => {
  const { peek, rightPanel } = bench()
  expect(peek.open(target(task, 'a'))).toBe(true)
  expect(peek.open(target(task, 'a'))).toBe(true)
  expect(shown(peek)).toEqual([1, 'a', ['a']])
  expect(rightPanel.holder()).toBe('peek')
  peek.open(target(goal, 'a'))
  peek.open(target(task, 'a'))
  peek.open(target(task, 'b'))
  expect(shown(peek)).toEqual([4, 'b', ['b']])
  expect(peek.back()).toBe(true)
  expect(shown(peek)).toEqual([3, 'a', ['a']])
  expect(peek.close()).toBe(true)
  expect(shown(peek)).toEqual([0, undefined, []])
  expect(rightPanel.holder()).toBeUndefined()
  expect(peek.close()).toBe(true)
  peek.open(target(task, 'a'))
  expect(peek.back()).toBe(true)
  expect(shown(peek)).toEqual([0, undefined, []])
})

it('follows only the shown target heading', () => {
  const { peek, source } = bench()
  peek.open(target(task, 'a'))
  source('a').set([{ id: 'a', label: 'Renamed' }])
  expect(shown(peek)).toEqual([1, 'a', ['Renamed']])
  peek.open(target(task, 'b'))
  source('a').set([{ id: 'a', label: 'Hidden' }])
  expect(shown(peek)).toEqual([2, 'b', ['b']])
})

it('fails loudly for a kind without both a definition and a body', () => {
  const { peek, bodies, disposeTask } = bench()
  expect(() => peek.register(task, { crumbs: () => createSnapshotStore([]), expand: () => {} })).toThrow('already registered')
  bodies.delete(goal)
  expect(() => peek.open(target(goal, 'a'))).toThrow('needs a definition and a shell.peek body')
  disposeTask()
  expect(() => peek.open(target(task, 'a'))).toThrow('needs a definition and a shell.peek body')
})

it('drops entries whose definition or body disappears and ignores a stale disposer', () => {
  const { peek, bodies, disposeTask, source } = bench()
  peek.open(target(goal, 'g'))
  peek.open(target(task, 't'))
  peek.retain()
  expect(shown(peek)).toEqual([2, 't', ['t']])
  disposeTask()
  expect(shown(peek)).toEqual([1, 'g', ['g']])
  peek.register(task, { crumbs: source, expand: () => {} })
  disposeTask()
  expect(peek.open(target(task, 't'))).toBe(true)
  bodies.clear()
  peek.retain()
  expect(shown(peek)).toEqual([0, undefined, []])
})

it('does not open while the right side holder refuses, and closes when another panel claims it', () => {
  const { peek, rightPanel } = bench()
  const release = rightPanel.claim('sheet', () => false)
  expect(peek.open(target(task, 'a'))).toBe(false)
  expect(shown(peek)).toEqual([0, undefined, []])
  release?.()
  peek.open(target(task, 'a'))
  expect(rightPanel.claim('dock', () => true)).toBeDefined()
  expect(shown(peek)).toEqual([0, undefined, []])
})

it('asks inner sheets newest first and keeps the stack when one refuses', async () => {
  const { peek, rightPanel, expand } = bench()
  peek.open(target(task, 'a'))
  peek.open(target(task, 'b'))
  const asked: string[] = []
  let allow = false
  const disposeOuter = peek.guard(() => { asked.push('outer'); return true })
  const disposeInner = peek.guard(() => { asked.push('inner'); return allow })
  expect(peek.open(target(task, 'c'))).toBe(false)
  expect(peek.back()).toBe(false)
  expect(peek.close()).toBe(false)
  await peek.expand()
  expect(expand).not.toHaveBeenCalled()
  expect(rightPanel.claim('dock', () => true)).toBeUndefined()
  expect(shown(peek)).toEqual([2, 'b', ['b']])
  expect(asked).toEqual(['inner', 'inner', 'inner', 'inner', 'inner'])
  asked.length = 0
  allow = true
  expect(peek.back()).toBe(true)
  expect(asked).toEqual(['inner', 'outer'])
  disposeInner()
  disposeOuter()
})

it('skips a guard withdrawn during dismissal and refuses reentrant dismissal', () => {
  const { peek } = bench()
  peek.open(target(task, 'a'))
  const older = vi.fn(() => false)
  const disposeOlder = peek.guard(older)
  let reentrant: boolean | undefined
  peek.guard(() => {
    reentrant = peek.close()
    disposeOlder()
    return true
  })
  expect(peek.close()).toBe(true)
  expect(reentrant).toBe(false)
  expect(older).not.toHaveBeenCalled()
})

it('discards the stack on reset without asking inner sheets', () => {
  const { peek, rightPanel } = bench()
  peek.open(target(task, 'a'))
  const guard = vi.fn(() => false)
  peek.guard(guard)
  peek.reset()
  expect(guard).not.toHaveBeenCalled()
  expect(shown(peek)).toEqual([0, undefined, []])
  expect(rightPanel.holder()).toBeUndefined()
})

it('expands through the owner, then closes only the stack it expanded', async () => {
  const { peek, expand } = bench()
  await peek.expand()
  expect(expand).not.toHaveBeenCalled()
  peek.open(target(task, 'a'))
  await peek.expand()
  expect(expand).toHaveBeenLastCalledWith('a')
  expect(shown(peek)).toEqual([0, undefined, []])
  peek.open(target(task, 'a'))
  expand.mockImplementationOnce(() => { peek.open(target(task, 'later')) })
  await peek.expand()
  expect(shown(peek)).toEqual([2, 'later', ['later']])
  expand.mockRejectedValueOnce(new Error('no page'))
  await expect(peek.expand()).rejects.toThrow('no page')
  expect(shown(peek)).toEqual([2, 'later', ['later']])
})

it('keeps the peek when the owner navigates during a full-page command that fails', async () => {
  const { peek, expand } = bench()
  peek.open(target(task, 'a'))
  expand.mockImplementationOnce(async () => {
    peek.navigated()
    throw new Error('no page')
  })
  await expect(peek.expand()).rejects.toThrow('no page')
  expect(shown(peek)).toEqual([1, 'a', ['a']])
  expand.mockImplementationOnce(() => { peek.navigated() })
  await peek.expand()
  expect(shown(peek)).toEqual([0, undefined, []])
  peek.open(target(task, 'a'))
  peek.navigated()
  expect(shown(peek)).toEqual([0, undefined, []])
})

it('keeps the shown entry\'s occurrence when an entry below it is dropped', () => {
  const { peek, disposeTask } = bench()
  peek.open(target(task, 'below'))
  peek.open(target(goal, 'top'))
  const before = peek.view.getSnapshot().occurrence
  disposeTask()
  expect(peek.view.getSnapshot()).toMatchObject({ depth: 1, occurrence: before })
  peek.close()
  peek.open(target(goal, 'top'))
  expect(peek.view.getSnapshot().occurrence).not.toBe(before)
})
