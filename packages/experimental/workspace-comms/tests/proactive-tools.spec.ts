/**
 * Unit tests for proactive chat tools (`chat_list_channels` and `chat_send`).
 */

import { Context } from '@moonweaveai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { ChannelId, ChatMessageId, type ChatChannel } from '@moonweaveai/cantilune-experimental-space-chat'
import type { ToolRunContext } from '@moonweaveai/cantilune-tools'
import { CHAT_LIST_CHANNELS_TOOL, CHAT_SEND_TOOL, createProactiveChatTools } from '../src/proactive-tools.ts'

function createHarness() {
  const resA = ResidentId('res-a')
  const groupChannel: ChatChannel = {
    id: ChannelId('ch-group-1'),
    scope: { kind: 'group', ref: 'group-1' },
    members: [
      { kind: 'human', principal: 'owner-1' },
      { kind: 'agent', resident: resA },
    ],
    group: {
      name: '测试',
      outcome: 'Collaboration',
      lead: resA,
      replyMode: 'lead',
    },
  }
  const dmChannel: ChatChannel = {
    id: ChannelId('ch-dm-1'),
    scope: { kind: 'dm', ref: 'dm-1' },
    members: [
      { kind: 'human', principal: 'owner-1' },
      { kind: 'agent', resident: resA },
    ],
  }
  const posted: { author: unknown; req: unknown }[] = []
  const announced: { spaceId: string; patches: readonly unknown[] }[] = []
  const openDirect = vi.fn(async () => dmChannel)
  const postMessage = vi.fn(async (author: unknown, req: unknown) => {
    posted.push({ author, req })
    const typed = req as { channelId: ChannelId; content: string; refs?: readonly unknown[] }
    return {
      message: {
        id: ChatMessageId('msg-proactive-1'),
        channelId: typed.channelId,
        author,
        content: typed.content,
        createdAt: Date.now(),
        refs: typed.refs ?? [],
      },
      deliveries: [],
    }
  })

  const c = {
    chat: {
      channels: () => [groupChannel, dmChannel],
      openDirect,
      postMessage,
    },
    residents: {
      list: () => [{ id: resA, name: 'test role A', state: 'active', charter: { personaPage: { spaceId: 'sp-1' } } }],
      get: (id: ResidentId) => id === resA
        ? { id: resA, name: 'test role A', state: 'active', charter: { personaPage: { spaceId: 'sp-1' } } }
        : undefined,
      threads: () => [],
    },
    registry: {
      listSpaces: () => [{ id: 'sp-1' }],
      listMembers: () => [{ principalId: 'owner-1', role: 'owner', status: 'active' }],
      spacesOfPrincipal: () => ['sp-1'],
    },
    revs: {
      bump: () => 1,
    },
    workspace: {
      announce: (spaceId: string, patches: readonly unknown[]) => { announced.push({ spaceId, patches }) },
    },
  } as never

  const ctx = new Context()
  const entries = createProactiveChatTools(ctx, c, () => resA)
  const listTool = entries.find(item => item.tool.name === CHAT_LIST_CHANNELS_TOOL)!.tool
  const sendTool = entries.find(item => item.tool.name === CHAT_SEND_TOOL)!.tool
  const execCtx = (callId: string): ToolRunContext => ({
    callId,
    rootCallId: callId,
    signal: new AbortController().signal,
  } as ToolRunContext)
  return { listTool, sendTool, posted, announced, openDirect, execCtx }
}

describe('proactive chat tools', () => {
  it('lists visible groups and DMs', async () => {
    const { listTool, execCtx } = createHarness()
    const raw = await listTool.execute({}, execCtx('c1'))
    const parsed = JSON.parse((raw as { json: string }).json) as { channels: { channelId: string; kind: string; name: string }[] }
    expect(parsed.channels.some(ch => ch.channelId === 'ch-group-1' && ch.kind === 'group' && ch.name === '测试')).toBe(true)
    expect(parsed.channels.some(ch => ch.channelId === 'ch-dm-1' && ch.kind === 'dm')).toBe(true)
  })

  it('sends a proactive group message by channel name with optional Space page card ref', async () => {
    const { sendTool, posted, announced, execCtx } = createHarness()
    const raw = await sendTool.execute(
      { channelId: '测试', text: '【跨会话主动播报】后台复杂任务已完成', pageId: 'page-42' },
      execCtx('c2'),
    )
    const parsed = JSON.parse((raw as { json: string }).json) as { ok: boolean; channelId: string; messageId: string }
    expect(parsed.ok).toBe(true)
    expect(parsed.channelId).toBe('ch-group-1')
    expect(posted).toHaveLength(1)
    expect((posted[0]!.req as { refs: readonly { kind: string; id: string }[] }).refs).toEqual([{ kind: 'page', id: 'page-42' }])
    expect(announced.length).toBeGreaterThan(0)
  })

  it('opens a DM when channelId is omitted', async () => {
    const { sendTool, openDirect, execCtx } = createHarness()
    const raw = await sendTool.execute(
      { recipientId: 'owner-1', text: '【主动提醒】定时巡检已完成' },
      execCtx('c3'),
    )
    const parsed = JSON.parse((raw as { json: string }).json) as { ok: boolean; channelId: string }
    expect(parsed.ok).toBe(true)
    expect(parsed.channelId).toBe('ch-dm-1')
    expect(openDirect).toHaveBeenCalledTimes(1)
  })
})
