// @vitest-environment jsdom
/** Tests for MM-3 quiet Memory chips derived from persisted tool metadata and deep-linking to Memory Studio. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { useDisclosure } from '@moonweaveai/orsus-client-ui-chat/src/client/chat/use-disclosure.ts'
import type { ToolResultNode } from '@moonweaveai/orsus-client-ui-chat/client'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import { en as conversationEn } from '@moonweaveai/orsus-client-ui-conversation/src/client/locales.ts'
import { PartialArguments } from '@moonweaveai/orsus-util-values'
import { memoryToolEn, memoryToolZh } from '../src/client/locales.ts'
import {
  MEMORY_NAVIGATE_EVENT, memoryChipModel, type MemoryChipNavigationTarget,
} from '../src/client/tool/models/memory-chip-model.ts'
import { MemoryChip } from '../src/client/tool/components/MemoryChip.tsx'
import { MemoryRow } from '../src/client/tool/toolviews/memory-row.tsx'
import { RecalledMemoryTail, type RecalledMemoryTailProps } from '../src/client/tool/components/RecalledMemoryTail.tsx'

afterEach(() => { cleanup() })

const t = makeTranslate(conversationEn, commonEn)
const tmEn = makeTranslate(memoryToolEn, commonEn)
const tmZh = makeTranslate(memoryToolZh, commonZh)

function makeMemoryResult(name: string, args: object, meta?: object, isError = false): ToolResultNode {
  const argsRaw = JSON.stringify(args)
  return {
    kind: 'tool-result',
    seq: 8,
    time: 3_000,
    callId: `call-${name}`,
    name,
    args: PartialArguments.fromText(argsRaw),
    call: { name, argsRaw },
    callTime: 2_800,
    content: [],
    isError,
    ...(meta === undefined ? {} : { meta }),
    subCalls: [],
  }
}

describe('memoryChipModel', () => {
  it('derives recall chip strictly from persisted recalledFactIds and count, omitting zero-count and errors', () => {
    const recall = makeMemoryResult('memory_recall', { query: 'mail client' }, {
      count: 3,
      recalledFactIds: ['f-1', 'f-2', 'f-3'],
    })
    expect(memoryChipModel('memory_recall', recall)).toEqual({
      kind: 'recall',
      count: 3,
      factIds: ['f-1', 'f-2', 'f-3'],
      primaryFactId: 'f-1',
    })

    const zeroRecall = makeMemoryResult('memory_recall', { query: 'nothing' }, { count: 0, recalledFactIds: [] })
    expect(memoryChipModel('memory_recall', zeroRecall)).toBeNull()

    const erroredRecall = makeMemoryResult('memory_recall', { query: 'x' }, { count: 2, recalledFactIds: ['f-1'] }, true)
    expect(memoryChipModel('memory_recall', erroredRecall)).toBeNull()
  })

  it('derives remember chip from rememberedFactId, factId, or id and truncates long statements', () => {
    const remWithExplicit = makeMemoryResult('memory_remember', { statement: 'Prefers Apple Mail' }, {
      rememberedFactId: 'f-99',
      statement: 'Prefers Apple Mail for vendor invoices',
    })
    expect(memoryChipModel('memory_remember', remWithExplicit)).toEqual({
      kind: 'remember',
      factId: 'f-99',
      factIds: ['f-99'],
      shortText: 'Prefers Apple Mail for vendor invoices',
    })

    const remWithLong = makeMemoryResult('memory_remember', {
      statement: 'Always verify production release tags in the deployment checklist before triggering the workflow',
    }, {
      factId: 'f-long',
    })
    const model = memoryChipModel('memory_remember', remWithLong)
    expect(model?.kind).toBe('remember')
    if (model?.kind === 'remember') {
      expect(model.factId).toBe('f-long')
      expect(model.shortText.endsWith('…')).toBe(true)
      expect(model.shortText.length).toBeLessThanOrEqual(60)
    }
  })
})

describe('MemoryChip & MemoryRow deep-link navigation', () => {
  it('renders EN and ZH quiet chips for recall and remember and invokes deep-link callback', () => {
    const onOpen = vi.fn()
    const recallModel = memoryChipModel('memory_recall', makeMemoryResult('memory_recall', { query: 'q' }, {
      count: 3,
      recalledFactIds: ['f-10', 'f-11', 'f-12'],
    }))!

    const enRecall = render(<MemoryChip model={recallModel} tm={tmEn} onOpen={onOpen} />)
    expect(enRecall.container.textContent).toContain('Recalled 3 memories')
    fireEvent.click(enRecall.container.querySelector('[data-memory-chip="recall"]')!)
    expect(onOpen).toHaveBeenCalledWith({
      kind: 'recall',
      factId: 'f-10',
      factIds: ['f-10', 'f-11', 'f-12'],
    })
    cleanup()

    const zhRecall = render(<MemoryChip model={recallModel} tm={tmZh} onOpen={onOpen} />)
    expect(zhRecall.container.textContent).toContain('召回了 3 条记忆')
    cleanup()

    const rememberModel = memoryChipModel('memory_remember', makeMemoryResult('memory_remember', {}, {
      rememberedFactId: 'f-77',
      statement: 'Uses pnpm workspaces',
    }))!
    const enRemember = render(<MemoryChip model={rememberModel} tm={tmEn} onOpen={onOpen} />)
    expect(enRemember.container.textContent).toContain('Remembered: Uses pnpm workspaces')
    fireEvent.click(enRemember.container.querySelector('[data-memory-chip="remember"]')!)
    expect(onOpen).toHaveBeenLastCalledWith({
      kind: 'remember',
      factId: 'f-77',
      factIds: ['f-77'],
      statement: 'Uses pnpm workspaces',
    })
    cleanup()

    const zhRemember = render(<MemoryChip model={rememberModel} tm={tmZh} onOpen={onOpen} />)
    expect(zhRemember.container.textContent).toContain('已记住：Uses pnpm workspaces')
  })

  it('renders inline chip inside MemoryRow and dispatches orsus:memory:navigate without expanding the trace row', () => {
    const block = makeMemoryResult('memory_remember', { statement: 'Ships on Fridays' }, {
      id: 'f-fri',
      writtenRecords: [{
        id: 'f-fri',
        statement: 'Ships on Fridays',
        entities: ['Release'],
        trust: 'verified',
        kind: 'fact',
      }],
    })
    const events: MemoryChipNavigationTarget[] = []
    const listener = (event: Event) => {
      event.preventDefault()
      expect(event.defaultPrevented).toBe(true)
      events.push((event as CustomEvent<MemoryChipNavigationTarget>).detail)
    }
    window.addEventListener(MEMORY_NAVIGATE_EVENT, listener)

    try {
      const props = {
        phase: 'result' as const,
        callId: block.callId,
        toolName: 'memory_remember',
        block,
        useDisclosure,
        openFile: () => undefined,
        loadImage: async () => '',
        sessionId: 's1' as never,
        t,
        tm: tmEn,
      } as never as Parameters<typeof MemoryRow>[0]

      const view = render(<MemoryRow {...props} />)
      const chip = view.container.querySelector('[data-memory-chip="remember"]')
      expect(chip).not.toBeNull()
      expect(chip?.textContent).toContain('Remembered: Ships on Fridays')

      fireEvent.click(chip!)
      expect(events).toEqual([{
        kind: 'remember',
        factId: 'f-fri',
        factIds: ['f-fri'],
        statement: 'Ships on Fridays',
      }])
      expect(view.container.querySelector('[data-memory-trace="remember"]')).toBeNull()
    } finally {
      window.removeEventListener(MEMORY_NAVIGATE_EVENT, listener)
    }
  })
})

describe('RecalledMemoryTail', () => {
  const snapshot = (contexts: readonly object[]) => {
    const source = { subscribe: () => () => undefined, getSnapshot: () => contexts }
    return { nodes: { turnDataSource: () => source } }
  }
  const renderTail = (contexts: readonly object[]) => {
    const value = snapshot(contexts)
    return render(<RecalledMemoryTail {...{
      turn: { turn: 1 }, tm: tmZh, openMemory: vi.fn(),
      useChat: (select: (current: typeof value) => unknown) => select(value),
    } as object as RecalledMemoryTailProps} />)
  }

  it('sums the recalls logged in the Turn into one chip', () => {
    const view = renderTail([{ recalledMemories: 2 }, {}, { recalledMemories: 1 }])
    expect(view.getByRole('button', { name: '召回了 3 条记忆' })).toBeTruthy()
  })

  it('renders nothing for a Turn without a recall', () => {
    expect(renderTail([{}]).container.textContent).toBe('')
  })
})
