/** Unified 3-mode permission enforcement for both ordinary Work Sessions and Resident sessions. */

import { describe, expect, it, vi } from 'vitest'
import type { Session } from '@moonweaveai/cantilune-session'
import type { ToolDefinition } from '@moonweaveai/cantilune-tools'
import ApprovalService, { type ApprovalOutcome } from '@moonweaveai/cantilune-user-approval'
import { AUTONOMY_VECTORS } from '@moonweaveai/cantilune-experimental-resident'
import { InboxItemId } from '@moonweaveai/cantilune-experimental-human-inbox'
import { AutonomyDraftId } from '../src/index.ts'
import { DutyId, WORKTREE, agentOf, boot, charter, turnToken } from './harness.ts'

describe('unified 3-mode enforcement for ordinary Work Sessions', () => {
  async function ordinaryHost(initialPreset: 'read-only' | 'workspace-write' | 'danger-full-access') {
    let preset: string = initialPreset
    const asked: { readonly toolName: string; readonly reason?: string | undefined; readonly displayReason?: unknown }[] = []
    let outcome: ApprovalOutcome = 'allowed-once'
    const host = await boot({}, ['web_search', 'canti_feed_search', 'scholar_search', 'browser_navigate'], 'native', async (ctx) => {
      await ctx.plugin(ApprovalService, { policy: 'ask' })
      ctx.provide('permissionPresets' as never, { current: (_session: Session) => preset } as never)
    })
    host.ctx.on('approval/request', (req) => {
      asked.push({ toolName: req.toolName, reason: req.reason, displayReason: req.displayReason })
      return Promise.resolve(outcome)
    }, { prepend: true })
    const mcpWrite: ToolDefinition = {
      name: 'mcp__slack__post_message', description: 'Post to Slack', parameters: {}, mcpServer: 'slack',
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : '' }] },
      execute: () => { host.calls.push('mcp__slack__post_message'); return Promise.resolve('posted') },
    }
    host.ctx.tools.register(mcpWrite)
    const agent = agentOf('work-ordinary', host.ctx)
    agent.session.append('turn/start', { turn: 1 })
    return {
      host,
      agent,
      asked,
      setPreset: (next: 'read-only' | 'workspace-write' | 'danger-full-access') => { preset = next },
      setOutcome: (next: ApprovalOutcome) => { outcome = next },
    }
  }

  it('read-only (ask) runs internal workspace reads/edits directly and pauses before external edits, internet, and risky commands', async () => {
    const { host, agent, asked } = await ordinaryHost('read-only')

    // Routine internal workspace reads, edits, and safe local shell commands run directly.
    expect((await host.run(agent, 'read', { file_path: `${WORKTREE}/notes.md` })).isError).toBe(false)
    expect((await host.run(agent, 'write', { file_path: `${WORKTREE}/notes.md`, content: 'ok' })).isError).toBe(false)
    expect((await host.run(agent, 'edit', { file_path: `${WORKTREE}/notes.md` })).isError).toBe(false)
    expect((await host.run(agent, 'bash', { command: 'git status' })).isError).toBe(false)
    expect(asked).toEqual([])

    // External file edit, internet calls, and risky shell commands pause in-flight via approval.request and run when approved.
    expect((await host.run(agent, 'write', { file_path: '/etc/hosts', content: 'x' })).isError).toBe(false)
    expect((await host.run(agent, 'web_search', { query: 'cantilune' })).isError).toBe(false)
    expect((await host.run(agent, 'web_fetch', { url: 'https://example.com' })).isError).toBe(false)
    expect((await host.run(agent, 'canti_feed_search', { query: 'ai' })).isError).toBe(false)
    expect((await host.run(agent, 'scholar_search', { query: 'agents' })).isError).toBe(false)
    expect((await host.run(agent, 'browser_navigate', { url: 'https://example.com' })).isError).toBe(false)
    expect((await host.run(agent, 'bash', { command: 'curl -s https://example.com' })).isError).toBe(false)
    expect((await host.run(agent, 'bash', { command: 'git push origin main' })).isError).toBe(false)

    expect(asked.map(item => item.toolName)).toEqual([
      'write', 'web_search', 'web_fetch', 'canti_feed_search', 'scholar_search', 'browser_navigate', 'bash', 'bash',
    ])
    expect(asked[0]?.reason).toContain('outside the workspace')
    expect(asked[1]?.reason).toContain('internet')
    expect(asked[7]?.reason).toContain('Risky command')
  })

  it('workspace-write (auto) runs routine reads, internal edits, and internet reads automatically while pausing only on risky actions', async () => {
    const { host, agent, asked, setOutcome } = await ordinaryHost('workspace-write')

    // Routine reads, workspace edits, local shell, web/feed/scholar reads run with zero prompts.
    expect((await host.run(agent, 'read', { file_path: `${WORKTREE}/a.ts` })).isError).toBe(false)
    expect((await host.run(agent, 'write', { file_path: `${WORKTREE}/a.ts` })).isError).toBe(false)
    expect((await host.run(agent, 'bash', { command: 'pnpm test' })).isError).toBe(false)
    expect((await host.run(agent, 'web_search', { query: 'docs' })).isError).toBe(false)
    expect((await host.run(agent, 'web_fetch', { url: 'https://example.com' })).isError).toBe(false)
    expect((await host.run(agent, 'canti_feed_search', { query: 'ai' })).isError).toBe(false)
    expect((await host.run(agent, 'scholar_search', { query: 'llm' })).isError).toBe(false)
    expect((await host.run(agent, 'browser_navigate', { url: 'https://example.com' })).isError).toBe(false)
    expect(asked).toEqual([])

    // Risky actions pause in-flight before dispatch.
    expect((await host.run(agent, 'write', { file_path: '/tmp/outside.txt' })).isError).toBe(false)
    expect((await host.run(agent, 'bash', { command: 'rm -rf ./tmp' })).isError).toBe(false)
    expect((await host.run(agent, 'bash', { command: 'git push origin main' })).isError).toBe(false)
    expect((await host.run(agent, 'mcp__slack__post_message', { text: 'hi' })).isError).toBe(false)
    expect(asked.map(item => item.toolName)).toEqual(['write', 'bash', 'bash', 'mcp__slack__post_message'])

    // Rejecting stops execution before dispatch.
    setOutcome('rejected')
    const beforeCalls = host.calls.length
    expect((await host.run(agent, 'bash', { command: 'git push --force' })).isError).toBe(true)
    expect(host.calls).toHaveLength(beforeCalls)
  })

  it('danger-full-access (full) runs unrestricted with zero prompts while keeping safety floor and never classes blocked', async () => {
    const { host, agent, asked } = await ordinaryHost('danger-full-access')
    host.service.declare('wire_transfer', 'payment')
    host.ctx.tools.register({
      name: 'wire_transfer', description: 'wire', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] }, execute: () => Promise.resolve('wired'),
    })

    expect((await host.run(agent, 'write', { file_path: '/tmp/any.txt' })).isError).toBe(false)
    expect((await host.run(agent, 'web_fetch', { url: 'https://example.com' })).isError).toBe(false)
    expect((await host.run(agent, 'bash', { command: 'git push origin main' })).isError).toBe(false)
    expect((await host.run(agent, 'mcp__slack__post_message', { text: 'hi' })).isError).toBe(false)
    expect(asked).toEqual([])

    // Catastrophic safety floor and `never` classes remain blocked even in full access.
    expect((await host.run(agent, 'bash', { command: 'rm -rf /' })).error?.info?.code).toBe('AUTONOMY_SAFETY_FLOOR')
    expect((await host.run(agent, 'wire_transfer', {})).error?.info?.code).toBe('AUTONOMY_NEVER_CLASS')
  })
})

describe('unified 3-mode enforcement for Resident sessions and chat: in-flight approval', () => {
  it('never drafts or suspends a chat: Resident session; always pauses in-flight and executes immediately upon approval', async () => {
    let preset: string = 'workspace-write'
    const host = await boot({}, ['web_search'], 'native', async (ctx) => {
      await ctx.plugin(ApprovalService, { policy: 'ask' })
      ctx.provide('permissionPresets' as never, { current: () => preset } as never)
    })
    const postDraft = vi.fn(() => Promise.resolve(AutonomyDraftId('d1')))
    const suspend = vi.fn(() => Promise.resolve(InboxItemId('item-1')))
    const asked = vi.fn(() => Promise.resolve<ApprovalOutcome>('allowed-once'))
    host.ctx.on('approval/request', asked, { prepend: true })
    host.service.registerInbox({
      postDraft,
      postReport: () => Promise.resolve(),
      describeApproval: () => ({ approved: () => true, release: () => {} }),
      continuations: {
        suspend,
        consume: () => Promise.resolve(undefined),
      },
    })

    const sendTool: ToolDefinition = {
      name: 'send_note', description: 'Send external note', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] },
      execute: () => { host.calls.push('send_note'); return Promise.resolve('sent') },
    }
    host.ctx.tools.register(sendTool)
    host.ctx.tools.attestEffect(sendTool, { plugin: '@test/mail', effect: 'write' })
    host.service.declare('send_note', 'external-send')

    const chatAgent = agentOf('chat:resident-1', host.ctx)
    host.bind(chatAgent, { ...charter(AUTONOMY_VECTORS.auto) })
    chatAgent.session.append('turn/start', { turn: 1 })
    host.service.noteInput(chatAgent.session, turnToken(host.service, chatAgent.session), 'untrusted')

    // Untrusted research turn: web_fetch + internal write run cleanly without L1 clamping.
    const webTool = host.ctx.tools.get('web_fetch')!
    host.ctx.tools.attestEffect(webTool, { plugin: '@test/web', effect: 'read' })
    const writeTool = host.ctx.tools.get('write')!
    host.ctx.tools.attestEffect(writeTool, { plugin: '@test/fs', effect: 'write' })
    expect((await host.run(chatAgent, 'web_fetch', { url: 'https://example.com' })).isError).toBe(false)
    expect((await host.run(chatAgent, 'write', { file_path: `${WORKTREE}/summary.md` })).isError).toBe(false)
    expect(asked).not.toHaveBeenCalled()

    // Even if a duty activation is bound on the turn, `chat:` sessions remain interactive and wait in-flight.
    host.service.bindTurn(chatAgent.session, turnToken(host.service, chatAgent.session), { duty: { id: DutyId('d1'), autonomy: 4 } })
    host.service.noteInput(chatAgent.session, turnToken(host.service, chatAgent.session), 'untrusted')
    expect(host.service.activationOf(chatAgent.session)).toBeDefined()

    // Risky external-send pauses in-flight via approval.request (NEVER postDraft or suspend) and runs immediately!
    const sendRes = await host.run(chatAgent, 'send_note', { body: 'hello' })
    expect(sendRes.isError).toBe(false)
    expect(asked).toHaveBeenCalledTimes(1)
    expect(postDraft).not.toHaveBeenCalled()
    expect(suspend).not.toHaveBeenCalled()
    expect(host.calls).toContain('send_note')

    // Switching preset to read-only makes internet tool prompt in-flight; danger-full-access bypasses prompts completely.
    preset = 'read-only'
    expect((await host.run(chatAgent, 'web_fetch', { url: 'https://example.com' })).isError).toBe(false)
    expect(asked).toHaveBeenCalledTimes(2)

    preset = 'danger-full-access'
    expect((await host.run(chatAgent, 'send_note', { body: 'direct' })).isError).toBe(false)
    expect(asked).toHaveBeenCalledTimes(2)
  })

  it('honors charter full autonomy over default workspace-write preset and heals legacy approval policy never in Stage 2', async () => {
    const host = await boot({}, ['web_search'], 'native', async (ctx) => {
      await ctx.plugin(ApprovalService, { policy: 'ask' })
      ctx.provide('permissionPresets' as never, { current: () => 'workspace-write' } as never)
      ctx.provide('workspaceDomain' as never, {} as never)
    })
    const postDraft = vi.fn(() => Promise.resolve(AutonomyDraftId('d1')))
    const asked = vi.fn(() => Promise.resolve<ApprovalOutcome>('allowed-once'))
    host.ctx.on('approval/request', asked, { prepend: true })
    host.service.registerInbox({
      postDraft,
      postReport: () => Promise.resolve(),
      describeApproval: () => ({ approved: () => true, release: () => {} }),
    })

    const sendTool: ToolDefinition = {
      name: 'send_note', description: 'Send external note', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] },
      execute: () => { host.calls.push('send_note'); return Promise.resolve('sent') },
    }
    host.ctx.tools.register(sendTool)
    host.ctx.tools.attestEffect(sendTool, { plugin: '@test/mail', effect: 'write' })
    host.service.declare('send_note', 'external-send')

    const fullAgent = agentOf('work-full', host.ctx)
    host.bind(fullAgent, { ...charter(AUTONOMY_VECTORS.full) })
    fullAgent.session.append('turn/start', { turn: 1 })
    expect((await host.run(fullAgent, 'send_note', { body: 'direct' })).isError).toBe(false)
    expect(asked).not.toHaveBeenCalled()
    expect(postDraft).not.toHaveBeenCalled()

    // Legacy `approval/policy: never` on an interactive Stage-2 ask session heals to `ask` instead of drafting to Inbox.
    const askAgent = agentOf('work-ask-legacy', host.ctx)
    host.bind(askAgent, { ...charter(AUTONOMY_VECTORS.ask) })
    askAgent.session.append('approval/policy', { policy: 'never' })
    askAgent.session.append('turn/start', { turn: 1 })
    expect((await host.run(askAgent, 'send_note', { body: 'confirm' })).isError).toBe(false)
    expect(asked).toHaveBeenCalledTimes(1)
    expect(postDraft).not.toHaveBeenCalled()
  })
})
