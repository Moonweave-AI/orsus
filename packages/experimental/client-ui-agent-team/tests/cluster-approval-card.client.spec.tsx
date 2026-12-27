// @vitest-environment jsdom
/** The inline card of a CLI agent's approval: what will happen, and the answers it takes. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { createClusterMutationHandlers } from '../src/client/cluster-actions.ts'
import { ClusterInlineQuestionBox } from '../src/client/ClusterDetailPanel.tsx'
import { resolveInlinePrompt } from '../src/client/cluster-format.ts'
import type { ClusterInlinePrompt } from '../src/client/cluster-types.ts'
import { en, zh } from '../src/client/locales.ts'
import type { SwarmAgentNode } from '../src/client/swarm-data.ts'

afterEach(cleanup)

const node = { id: 'codex', displayName: 'Codex', waitingItems: [] } as never as SwarmAgentNode
const entry = {
  approvalId: 'a', runId: 'r', harnessId: 'codex', toolName: 'commandExecution', riskLevel: 'medium', createdAt: 1,
  reason: 'codex wants to run the command: docker ps',
}
const promptOf = (more: object): ClusterInlinePrompt => resolveInlinePrompt(node, undefined, undefined, undefined, {
  runs: [{ runId: 'r', harnessId: 'codex' }], fanOuts: [], harnesses: [], pendingApprovals: [{ ...entry, ...more }],
} as never)!
const named = {
  displayReason: { en: entry.reason, zh: 'codex 请求运行命令：docker ps' },
  similar: { en: 'commands that start with `docker`', zh: '以 `docker` 开头的命令' },
}

describe('a CLI agent approval on the cluster card', () => {
  it('shows the command in the reader’s language and sends the chosen answer', async () => {
    const onDecide = vi.fn(async () => true)
    const { container } = render(<ClusterInlineQuestionBox prompt={promptOf(named)} readOnly={false} onDecide={onDecide}
      t={makeTranslate(zh, commonZh)} resolveText={text => text['zh'] ?? text.en} />)
    expect(container.textContent).toContain('codex 请求运行命令：docker ps')
    expect(container.textContent).toContain('同类指：以 `docker` 开头的命令')
    for (const [name, decision] of [
      ['仅允许本次', 'allow'], ['本次会话内同类都允许', 'allow-session'], ['以后同类都允许', 'allow-always'], ['拒绝', 'deny'],
    ] as const) {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name }))
        await Promise.resolve()
      })
      expect(onDecide).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'a' }), decision, undefined, undefined)
    }
  })

  it('shows the English words without a resolver, and no standing answer without `similar`', () => {
    const { container } = render(<ClusterInlineQuestionBox prompt={promptOf({ displayReason: named.displayReason })}
      readOnly={false} onDecide={vi.fn()} t={makeTranslate(en, commonEn)} />)
    expect(container.textContent).toContain(entry.reason)
    expect([...container.querySelectorAll('button')].map(button => button.textContent))
      .toEqual([en['cluster.allowOnce'], en['cluster.deny']])
  })

  it('keeps the plain reason of an entry without words in two languages, and counts changed lines', () => {
    expect(promptOf({})).not.toHaveProperty('localizedDetail')
    const { container } = render(<ClusterInlineQuestionBox
      prompt={{ id: 'i', source: 'inbox-approval', title: 'Change', detail: 'two lines', deletedLines: 2 }} readOnly={false} onDecide={vi.fn()}
      t={makeTranslate(en, commonEn)} />)
    expect(container.textContent).toContain('−2')
    cleanup()
    expect(render(<ClusterInlineQuestionBox prompt={{ id: 'i', source: 'inbox-approval', title: 'Change', addedLines: 3 }}
      readOnly={false} onDecide={vi.fn()} t={makeTranslate(en, commonEn)} />).container.textContent).toContain('+3')
  })

  it('delivers a standing answer to the fleet queue', async () => {
    const resolveFleetApproval = vi.fn(async () => ({ resolved: true }))
    const handlers = createClusterMutationHandlers({
      getWs: () => undefined, getRemotes: () => ({ harnessFleet: { resolveFleetApproval } }), getSignal: () => undefined,
    } as never)
    await handlers.decidePrompt(promptOf(named), 'allow-always')
    expect(resolveFleetApproval).toHaveBeenCalledWith('a', 'allow-always', undefined)
  })
})
