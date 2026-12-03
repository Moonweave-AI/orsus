/** Turn trust for memory writes, and the human confirmation seam between `memory_remember` and the inbox. */

import { describe, expect, it, vi } from 'vitest'
import { InboxItemId, type HumanInboxItem, type HumanInboxService, type NewInboxItem } from '@moonweaveai/dsh-experimental-human-inbox'
import { SessionId } from '@moonweaveai/dsh-session'
import {
  AutonomyMemoryConfirmationConflict, AutonomyMemoryConfirmationUnavailable, AutonomyNoRecipient, AutonomyServiceImpl, createHumanInboxPort,
  DEFAULT_MERGE_DEPLOY_PATTERNS, MEMORY_CONFIRMATION_SECTION, type ConfirmableFactId, type MemoryConfirmationRequest,
} from '../src/index.ts'
import { agentOf, charter, ResidentId, WORKTREE } from './harness.ts'

const FACT = 'fact-1' as ConfirmableFactId
const request: MemoryConfirmationRequest = { residentId: ResidentId('ada'), fact: FACT, statement: 'Acme pays on net 30', session: SessionId('s1') }

describe('turnUntrusted', () => {
  it('is true without a verified input, false after one, and true again once untrusted input joins', () => {
    const service = new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true)
    const agent = agentOf('s-turn')
    expect(service.turnUntrusted(agent.session)).toBe(true)
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
    const token = service.turnToken(agent.session)
    if (token === undefined) throw new Error('no turn token')
    expect(service.turnUntrusted(agent.session)).toBe(true)
    service.noteInput(agent.session, token, 'verified')
    expect(service.turnUntrusted(agent.session)).toBe(false)
    service.noteInput(agent.session, token, 'untrusted')
    expect(service.turnUntrusted(agent.session)).toBe(true)
  })

  it('caps every class at L1 after a recalled untrusted fact marks the turn', () => {
    const service = new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true)
    const agent = agentOf('s-cap')
    service.registerWriteScope(() => [WORKTREE])
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
    const token = service.turnToken(agent.session)
    if (token === undefined) throw new Error('no turn token')
    service.noteInput(agent.session, token, 'verified')
    const levelOf = () => service.evaluate(agent, 'write', { file_path: 'a' }, charter({ 'write-domain': 4 })).effectiveLevel
    expect(levelOf()).toBe(4)
    service.noteInput(agent.session, token, 'untrusted')
    expect(levelOf()).toBe(1)
  })
})

describe('memory confirmation', () => {
  const make = () => new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true)

  it('fails when no inbox provider can post it', async () => {
    const service = make()
    await expect(service.requestMemoryConfirmation(request)).rejects.toBeInstanceOf(AutonomyMemoryConfirmationUnavailable)
    service.registerInbox({ postDraft: vi.fn(), postReport: vi.fn(), describeApproval: vi.fn() })
    await expect(service.requestMemoryConfirmation(request)).rejects.toMatchObject({ code: 'memory-confirmation-unavailable' })
  })

  it('posts through the registered inbox port', async () => {
    const service = make()
    service.registerInbox({
      postDraft: vi.fn(), postReport: vi.fn(), describeApproval: vi.fn(), postMemoryConfirmation: () => Promise.resolve('item-9'),
    })
    expect(await service.requestMemoryConfirmation(request)).toBe('item-9')
  })

  it('keeps one handler and applies a confirmation to it until it is disposed', async () => {
    const service = make()
    const handler = vi.fn(() => Promise.resolve())
    const dispose = service.registerMemoryConfirmation(handler)
    expect(() => service.registerMemoryConfirmation(handler)).toThrow(AutonomyMemoryConfirmationConflict)
    const confirmation = { residentId: request.residentId, fact: FACT, principal: 'owner', itemId: 'item-1' }
    await service.applyMemoryConfirmation(confirmation)
    expect(handler).toHaveBeenCalledWith(confirmation)
    dispose()
    await service.applyMemoryConfirmation(confirmation)
    expect(handler).toHaveBeenCalledOnce()
  })
})

describe('human inbox port memory confirmation', () => {
  function inbox() {
    const posted: NewInboxItem[] = []
    const service: Pick<HumanInboxService, 'post' | 'get' | 'describeToolApproval'> = {
      post: (item) => {
        posted.push(item)
        return Promise.resolve({
          id: InboxItemId('item-1'), kind: item.kind, to: item.to, from: item.from, title: item.title, body: item.body,
          basis: item.basis ?? {}, section: item.section ?? item.kind, state: 'open', createdAt: 1,
        } as HumanInboxItem)
      },
      get: () => undefined,
      describeToolApproval: () => ({ approved: () => false, decision: () => undefined, release: () => {} }),
    }
    return { posted, service }
  }

  it('posts a proposal to the charter humans that names the fact', async () => {
    const { posted, service } = inbox()
    const port = createHumanInboxPort(service, () => ['alice'], [], 2000)
    expect(await port.postMemoryConfirmation?.(request)).toBe('item-1')
    expect(posted[0]).toMatchObject({
      kind: 'proposal', to: ['alice'], section: MEMORY_CONFIRMATION_SECTION, from: { kind: 'agent', resident: 'ada' },
      basis: { facts: [FACT] },
    })
    expect(posted[0]?.body).toContain('Acme pays on net 30')
  })

  it('refuses without a recipient', async () => {
    const { posted, service } = inbox()
    const port = createHumanInboxPort(service, () => [], [], 2000)
    await expect(port.postMemoryConfirmation?.(request)).rejects.toBeInstanceOf(AutonomyNoRecipient)
    expect(posted).toEqual([])
  })
})
