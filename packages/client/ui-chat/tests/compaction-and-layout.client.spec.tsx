// @vitest-environment jsdom
/**
 * Focused regression tests for P1-30 (centered scroll-to-latest), P1-31 (canonical OrsusMark
 * on compaction rows), and P1-35 (compact message display density styles).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChatViewSlotProps, CommandNode, CompactionSummaryNode } from '../src/client/index.ts'
import { CompactionCommandCard } from '../src/client/chat/CompactionCommandCard.tsx'
import { CompactionItem } from '../src/client/chat/CompactionItem.tsx'

afterEach(cleanup)

const t = ((key: string, params?: Record<string, string | number>) =>
  params === undefined ? key : `${key} ${JSON.stringify(params)}`) as ChatViewSlotProps['t']

const readChatCss = (name: string): string =>
  readFileSync(join(import.meta.dirname, `../src/client/chat/${name}`), 'utf8')

const compactionNode: CompactionSummaryNode = {
  kind: 'compaction',
  seq: 8,
  time: 8_000,
  summary: 'Compacted summary body',
  summaryEventSeq: 7,
  shadowedItemCount: 12,
  shadowedTokenCount: 4_200,
}

const commandNode = (outcome: CommandNode['outcome']): CommandNode => ({
  kind: 'command',
  seq: 9,
  time: 9_000,
  commandId: 'cmd-compact' as CommandNode['commandId'],
  name: 'compact',
  args: '',
  outcome,
})

describe('P1-31: Canonical OrsusMark on compaction rows', () => {
  it('renders OrsusMark (1024x1024 lunar crescent) inside CompactionItem instead of Webhook icon', () => {
    const { container } = render(<CompactionItem node={compactionNode} t={t} />)
    const svg = container.querySelector('[data-compaction-icon="context"] svg')
    expect(svg).not.toBeNull()
    expect(svg?.getAttribute('viewBox')).toBe('0 0 1024 1024')
    expect(svg?.querySelectorAll('path')).toHaveLength(1)
  })

  it('renders OrsusMark on running and outcome CompactionCommandCard rows', () => {
    const running = render(<CompactionCommandCard node={commandNode(null)} t={t} />)
    expect(running.container.querySelector('svg[viewBox="0 0 1024 1024"]')).not.toBeNull()
    running.unmount()

    const settled = render(
      <CompactionCommandCard node={commandNode({ kind: 'success', text: 'Done' })} t={t} />,
    )
    expect(settled.container.querySelector('svg[viewBox="0 0 1024 1024"]')).not.toBeNull()
  })
})

describe('P1-30 & P1-35: Centered scroll-to-latest and compact message display styles', () => {
  it('centers .toBottomSlot and tracks --dsh-composer-height smoothly', () => {
    const css = readChatCss('ChatView.module.css')
    expect(css).toContain('justify-content: center;')
    expect(css).toContain('padding-right: 0;')
    expect(css).toContain('bottom: calc(var(--dsh-composer-height, 152px) + 12px);')
    expect(css).toContain('transition: bottom')
  })

  it('defines compact message display rules across chat stylesheets', () => {
    for (const file of [
      'ChatView.module.css',
      'MessageItem.module.css',
      'AssistantMarkdown.module.css',
      'MessageIconActions.module.css',
      'TurnProcessNodeView.module.css',
    ]) {
      expect(readChatCss(file), file).toContain(":global(body[data-message-display='compact'])")
    }
  })
})
