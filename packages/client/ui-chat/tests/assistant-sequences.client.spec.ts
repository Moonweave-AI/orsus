/** Assistant predecessor projection through replay, streaming, and loaded-window replacement. */
import { expect, it, vi } from 'vitest'
import { PartialArguments } from '@moonweaveai/cantilune-util-values'
import type { ChatNode } from '../src/client/contract/chat-nodes.ts'
import { ChatSnapshotBuilder } from '../src/client/conversation-nodes/chat-snapshot-builder.ts'

const timeline = { turnOrder: [], turns: new Map() }

function assistant(seq: number, status: 'running' | 'settled' = 'settled'): ChatNode<'assistant-step'> {
  return { key: `assistant:${seq}`, id: String(seq), target: 'chat', kind: 'assistant-step', anchorSeq: seq,
    location: { kind: 'session' }, visibility: 'visible',
    data: { status, turn: 1, step: seq, time: seq, blocks: [{ kind: 'text', text: `Reply ${seq}` }] } }
}

it('keeps predecessor sequences across tool and step rows and reproduces them on replay', async () => {
  const builder = new ChatSnapshotBuilder()
  const first = assistant(10)
  const second = assistant(20)
  const tool: ChatNode<'tool-call'> = { ...first, key: 'tool:25', kind: 'tool-call', anchorSeq: 25,
    data: { root: { phase: 'start', callId: 'call', name: 'echo', args: PartialArguments.EMPTY, argsRaw: '{}',
      time: 25, turn: 1, step: 20, subCalls: [] } } }
  const nodes = [first, second, tool, assistant(30), assistant(40), assistant(50), assistant(60)]
  let live = builder.replace({ nodes: [], timeline })
  for (const node of nodes) live = builder.apply({ upserts: [node], timeline })
  const predecessors = () => live.order.filter(key => live.nodes.get(key)?.kind === 'assistant-step').map((key) => {
    const node = live.nodes.get(key) as ChatNode<'assistant-step'>
    return { seq: node.anchorSeq, previous: node.data.previousAssistantSeq ?? null }
  })
  expect(predecessors()).toEqual([
    { seq: 10, previous: null }, { seq: 20, previous: 10 }, { seq: 30, previous: 20 },
    { seq: 40, previous: 30 }, { seq: 50, previous: 40 }, { seq: 60, previous: 50 },
  ])
  const expected = predecessors()
  live = new ChatSnapshotBuilder().replace({ nodes: [...nodes].reverse(), timeline })
  expect(predecessors()).toEqual(expected)
  await expect(`${JSON.stringify(expected, null, 2)}\n`).toMatchFileSnapshot('./expected/assistant-predecessors.json')
})

it('updates only the streamed row and repairs its successor on insertion, hiding, and paging', () => {
  const builder = new ChatSnapshotBuilder()
  const third = assistant(30)
  let snapshot = builder.replace({ nodes: [assistant(10), third], timeline })
  const firstChanged = vi.fn()
  const thirdChanged = vi.fn()
  snapshot.nodes.source('assistant:10').subscribe(firstChanged)
  snapshot.nodes.source('assistant:30').subscribe(thirdChanged)
  snapshot = builder.apply({ upserts: [assistant(20, 'running')], timeline })
  expect(snapshot.nodes.get(third.key)?.data).toMatchObject({ previousAssistantSeq: 20 })
  builder.publish()
  expect(firstChanged).not.toHaveBeenCalled()
  expect(thirdChanged).toHaveBeenCalledOnce()
  thirdChanged.mockClear()
  snapshot = builder.apply({ upserts: [assistant(20)], timeline })
  builder.publish()
  expect(thirdChanged).not.toHaveBeenCalled()
  snapshot = builder.apply({ upserts: [{ ...assistant(20), visibility: 'hidden' }], timeline })
  expect(snapshot.nodes.get(third.key)?.data).toMatchObject({ previousAssistantSeq: 10 })
  builder.publish()
  expect(thirdChanged).toHaveBeenCalledOnce()
  snapshot = builder.replace({ nodes: [third], timeline })
  expect(snapshot.nodes.get(third.key)?.data).not.toHaveProperty('previousAssistantSeq')
  snapshot = builder.replace({ nodes: [third, assistant(5), assistant(10)], timeline })
  expect(snapshot.nodes.get(third.key)?.data).toMatchObject({ previousAssistantSeq: 10 })
})
