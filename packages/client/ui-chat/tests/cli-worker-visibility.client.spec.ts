import { describe, expect, it } from 'vitest'
import { isVisibleChatNode } from '../src/client/contract/chat-visibility.ts'
import type { ChatNode } from '../src/client/contract/chat-nodes.ts'

const context = (kind: string): ChatNode => Object.assign({} as ChatNode, {
  kind: 'context', visibility: 'visible', data: { content: [{ type: 'text', text: 'x' }], source: { kind } },
})

describe('context rows', () => {
  it('shows the notice of a started CLI worker and hides ordinary context', () => {
    expect(isVisibleChatNode(context('cli-worker'))).toBe(true)
    expect(isVisibleChatNode(context('notice'))).toBe(false)
  })
})
