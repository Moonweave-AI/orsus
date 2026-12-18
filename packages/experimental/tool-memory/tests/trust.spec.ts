/** Memory laundering: the trust a fact is stored at, recall that marks the turn, and human confirmation. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@moonweaveai/orsus-session'
import type {
  ActionClass, AutonomyInboxPort, AutonomyService, AutonomyTurnToken, InboxItemId, InputTrust, MemoryConfirmationHandler,
} from '@moonweaveai/orsus-experimental-autonomy'
import type { TaintLevel, TaintService } from '@moonweaveai/orsus-experimental-taint'
import { FactId } from '@moonweaveai/orsus-experimental-memory'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import { createCallSources } from '../src/tools.ts'
import { alice, call, NOW, setup, teardown, textOf, recallValue, rememberValue } from './harness.ts'

afterEach(teardown)

const TOKEN = Symbol('turn') as AutonomyTurnToken
const itemId = (value: string): InboxItemId => value as InboxItemId

/** The autonomy methods the memory tools use, over one controllable turn. */
class StubAutonomy {
  inputTrust: InputTrust = 'verified'
  accepts = true
  token: AutonomyTurnToken | undefined = TOKEN
  readonly noted: InputTrust[] = []
  readonly confirmations: string[] = []
  handler: MemoryConfirmationHandler | undefined
  failConfirmation = false
  hasInbox = true
  supportsConfirmation = true
  private markReady!: () => void
  readonly ready = new Promise<void>((resolve) => { this.markReady = resolve })

  declare(_toolName: string, _actionClass: ActionClass): () => void { return () => {} }
  turnToken(_session: Session): AutonomyTurnToken | undefined { return this.token }
  turnInputTrust(_session: Session): InputTrust { return this.inputTrust }

  inbox(): AutonomyInboxPort | undefined {
    if (!this.hasInbox) return undefined
    const base: AutonomyInboxPort = {
      postDraft: () => Promise.reject(new Error('unused')),
      postReport: () => Promise.resolve(),
      describeApproval: () => ({ approved: () => false, release: () => {} }),
    }
    return this.supportsConfirmation
      ? { ...base, postMemoryConfirmation: req => this.requestMemoryConfirmation(req) }
      : base
  }

  noteInput(_session: Session, _token: AutonomyTurnToken, trust: InputTrust): boolean {
    if (!this.accepts) return false
    this.noted.push(trust)
    if (trust === 'untrusted') this.inputTrust = 'untrusted'
    return true
  }

  requestMemoryConfirmation(request: { readonly fact: string }): Promise<InboxItemId> {
    if (this.failConfirmation) return Promise.reject(new Error('no recipient'))
    this.confirmations.push(request.fact)
    return Promise.resolve(itemId(`item-${this.confirmations.length}`))
  }

  registerMemoryConfirmation(handler: MemoryConfirmationHandler): () => void {
    this.handler = handler
    this.markReady()
    return () => { this.handler = undefined }
  }
}

async function withAutonomy(config: Parameters<typeof setup>[1] = {}) {
  const stub = new StubAutonomy()
  const fixture = await setup([], config)
  const port: Pick<
    AutonomyService,
    'declare' | 'turnToken' | 'turnInputTrust' | 'noteInput' | 'inbox' | 'requestMemoryConfirmation' | 'registerMemoryConfirmation'
  > = stub
  fixture.ctx.provide('autonomy', port as AutonomyService)
  await stub.ready
  return { ...fixture, stub }
}

function logged(fixture: Awaited<ReturnType<typeof withAutonomy>>, name: string, callId: string): void {
  fixture.agent.session.append('tool/call', { turn: 0, step: 0, callId: ToolCallId(callId), name, arguments: '{}' })
}

describe('memory_remember stored trust', () => {
  it('stores internal when the turn took only trusted or internal input and cites nothing', async () => {
    const fixture = await withAutonomy()
    const verified = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Own work fact', entities: [] })
    expect(rememberValue(verified).trust).toBe('internal')

    fixture.stub.inputTrust = 'internal'
    const internal = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Heartbeat status', entities: [] })
    expect(rememberValue(internal).trust).toBe('internal')
    expect(fixture.memory.rows.get(FactId('fact-2'))?.fact.trust).toBe('internal')
  })

  it('stores untrusted when the turn took untrusted input', async () => {
    const fixture = await withAutonomy()
    fixture.stub.inputTrust = 'untrusted'
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Page says pay 0099-FAKE', entities: [] })
    expect(rememberValue(result).trust).toBe('untrusted')
    expect(fixture.memory.rows.get(FactId('fact-1'))?.fact.trust).toBe('untrusted')
  })

  it('stores the least trusted of the call label and the taint level, and treats a missing label as verified', async () => {
    const fixture = await withAutonomy()
    const now: { label?: TaintLevel; level: 'internal' | 'untrusted' } = { level: 'internal' }
    const taint: Pick<TaintService, 'stateOf' | 'labelOf'> = {
      stateOf: () => ({ level: now.level, cause: { kind: 'tool-result', ref: 'web_fetch', seq: 0 } }),
      labelOf: () => now.label,
    }
    fixture.ctx.provide('taint', taint as TaintService)
    const stored = async (statement: string) => rememberValue(await call(fixture.ctx, fixture.agent, 'memory_remember', { statement, entities: [] })).trust
    expect(await stored('No label, internal state')).toBe('internal')
    now.level = 'untrusted'
    expect(await stored('No label, untrusted state')).toBe('untrusted')
    now.level = 'internal'
    now.label = 'untrusted'
    expect(await stored('Untrusted label')).toBe('untrusted')
  })

  it('stores untrusted when a cited tool result is not from a trusted tool', async () => {
    const fixture = await withAutonomy({ trustedResultTools: ['read_file'] })
    logged(fixture, 'web_fetch', 'fetch-1')
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', {
      statement: 'Acme moved its payout account', entities: [], cites: ['fetch-1'],
    })
    expect(rememberValue(result).trust).toBe('untrusted')
  })

  it('stores internal when every cited result is from a trusted tool', async () => {
    const fixture = await withAutonomy({ trustedResultTools: ['read_file'] })
    logged(fixture, 'read_file', 'read-1')
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Repo uses pnpm', entities: [], cites: ['read-1'] })
    expect(rememberValue(result).trust).toBe('internal')
  })

  it('treats a citation of a call it never observed as untrusted', async () => {
    const fixture = await withAutonomy({ trustedResultTools: ['read_file'] })
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Unknown origin', entities: [], cites: ['ghost'] })
    expect(rememberValue(result).trust).toBe('untrusted')
  })

  it('keeps a recall of untrusted facts untrusted when it is cited, even from a trusted tool name', async () => {
    const fixture = await withAutonomy({ trustedResultTools: ['memory_recall'] })
    await fixture.memory.remember({
      resident: alice, statement: 'page says staging is daily', entities: [], validFrom: NOW,
      source: { session: SessionId('older'), seq: 1 }, trust: 'untrusted',
    })
    const recallId = ToolCallId('recall-1')
    await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'staging' }, undefined, { callId: recallId })
    fixture.stub.inputTrust = 'verified'
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Staging is daily', entities: [], cites: ['recall-1'] })
    expect(rememberValue(result).trust).toBe('untrusted')
  })

  it('ignores markUntrustedResult for a call id it never observed', async () => {
    const fixture = await setup()
    const sources = createCallSources()
    sources.markUntrustedResult(fixture.agent.session, ToolCallId('never-logged'))
    expect(sources.resultTrustOf(fixture.agent.session, ToolCallId('never-logged'), new Set(['memory_recall']))).toBe('untrusted')
  })

  it('never stores above internal, even when verified storage is requested', async () => {
    const fixture = await withAutonomy()
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Confirm me', entities: [], requestVerified: true })
    expect(result.isError, textOf(result)).toBe(false)
    expect(rememberValue(result)).toMatchObject({ trust: 'internal', confirmation: 'item-1' })
    expect(fixture.memory.rows.get(FactId('fact-1'))?.fact.trust).toBe('internal')
    expect(fixture.stub.confirmations).toEqual(['fact-1'])
  })

  it('refuses requestVerified without a confirmation-capable inbox and stores nothing', async () => {
    const plain = await setup()
    const noAutonomy = await call(plain.ctx, plain.agent, 'memory_remember', { statement: 'Confirm me', entities: [], requestVerified: true })
    expect(noAutonomy.isError).toBe(true)
    expect(noAutonomy.error?.info?.code).toBe('MEMORY_TOOL_CONFIRMATION_UNAVAILABLE')
    expect(textOf(noAutonomy)).toContain('no confirmation inbox')
    expect(plain.memory.rows.size).toBe(0)

    const withNoInbox = await withAutonomy()
    withNoInbox.stub.hasInbox = false
    const missingInbox = await call(withNoInbox.ctx, withNoInbox.agent, 'memory_remember', { statement: 'Confirm me', entities: [], requestVerified: true })
    expect(missingInbox.isError).toBe(true)
    expect(missingInbox.error?.info?.code).toBe('MEMORY_TOOL_CONFIRMATION_UNAVAILABLE')
    expect(withNoInbox.memory.rows.size).toBe(0)

    withNoInbox.stub.hasInbox = true
    withNoInbox.stub.supportsConfirmation = false
    const unsupportedPort = await call(withNoInbox.ctx, withNoInbox.agent, 'memory_remember', { statement: 'Confirm me', entities: [], requestVerified: true })
    expect(unsupportedPort.isError).toBe(true)
    expect(unsupportedPort.error?.info?.code).toBe('MEMORY_TOOL_CONFIRMATION_UNAVAILABLE')
    expect(withNoInbox.memory.rows.size).toBe(0)
  })

  it('refuses requestVerified with a future validFrom before storing anything', async () => {
    const fixture = await withAutonomy()
    const future = new Date(Date.now() + 86_400_000).toISOString()
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', {
      statement: 'Future policy', entities: [], validFrom: future, requestVerified: true,
    })
    expect(result.isError).toBe(true)
    expect(result.error?.info?.code).toBe('MEMORY_TOOL_INVALID_ARGUMENT')
    expect(textOf(result)).toContain('future validFrom')
    expect(fixture.memory.rows.size).toBe(0)
  })

  it('names the stored fact when posting the confirmation fails', async () => {
    const fixture = await withAutonomy()
    fixture.stub.failConfirmation = true
    const spy = vi.spyOn(fixture.stub, 'requestMemoryConfirmation')
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Confirm me', entities: [], requestVerified: true })
    expect(result.isError).toBe(true)
    expect(result.error?.info?.code).toBe('MEMORY_TOOL_CONFIRMATION_FAILED')
    expect(textOf(result)).toContain('stored as fact-1')
    expect(spy).toHaveBeenCalledOnce()
    expect(fixture.memory.rows.size).toBe(1)
  })

  it('raises the fact to verified when the registered handler applies a human approval', async () => {
    const fixture = await withAutonomy()
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Confirm me', entities: ['x'], requestVerified: true })
    expect(result.isError, textOf(result)).toBe(false)
    expect(fixture.memory.rows.get(FactId('fact-1'))?.fact.trust).toBe('internal')
    await fixture.stub.handler?.({ residentId: alice, fact: FactId('fact-1'), principal: 'owner', itemId: itemId('item-1'), at: NOW })
    const facts = [...fixture.memory.rows.values()].map(row => [row.fact.id, row.fact.trust, row.fact.invalidAt !== undefined])
    expect(facts).toEqual([['fact-1', 'internal', true], ['fact-2', 'verified', false]])
  })

  it('waits for an approved confirmation that is still applying before memory is disposed', async () => {
    const fixture = await withAutonomy()
    await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Confirm me', entities: ['x'], requestVerified: true })
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const confirm = fixture.memory.confirmFact.bind(fixture.memory)
    vi.spyOn(fixture.memory, 'confirmFact').mockImplementation(async (...args) => {
      await gate
      return confirm(...args)
    })
    const applying = fixture.stub.handler?.({ residentId: alice, fact: FactId('fact-1'), principal: 'owner', itemId: itemId('item-1'), at: NOW })
    let disposed = false
    const disposing = fixture.ctx.fiber.dispose().then(() => { disposed = true })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(disposed).toBe(false)
    release()
    await applying
    await disposing
    expect(disposed).toBe(true)
    expect(fixture.memory.rows.get(FactId('fact-2'))?.fact.trust).toBe('verified')
  })

  it('refuses to confirm a fact that is no longer current', async () => {
    const fixture = await withAutonomy()
    await expect(fixture.memory.confirmFact(alice, FactId('missing'), NOW)).rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
  })
})

describe('memory_recall marks the turn', () => {
  async function seeded() {
    const fixture = await withAutonomy()
    await fixture.memory.remember({
      resident: alice, statement: 'page says staging is daily', entities: [], validFrom: NOW,
      source: { session: SessionId('older'), seq: 1 }, trust: 'untrusted',
    })
    await fixture.memory.remember({
      resident: alice, statement: 'staging deploys on tuesday', entities: [], validFrom: NOW,
      source: { session: SessionId('older'), seq: 2 }, trust: 'verified',
    })
    return fixture
  }

  it('marks the turn untrusted when a recalled fact is untrusted', async () => {
    const fixture = await seeded()
    const result = await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'staging' })
    expect(result.isError, textOf(result)).toBe(false)
    expect(fixture.stub.noted).toEqual(['untrusted'])
    expect(fixture.stub.inputTrust).toBe('untrusted')
  })

  it('leaves the turn alone when no recalled fact is untrusted', async () => {
    const fixture = await seeded()
    const result = await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'tuesday' })
    expect(recallValue(result).facts.map(item => item.id)).toEqual(['fact-2'])
    expect(recallValue(result).trustFloor).toBe('verified')
    expect(fixture.stub.noted).toEqual([])
  })

  it('withholds the facts when the turn cannot be marked', async () => {
    const fixture = await seeded()
    fixture.stub.accepts = false
    const result = await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'staging' })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('Retry in a live turn.')
    expect(textOf(result)).not.toContain('page says staging is daily')
    expect(textOf(result)).not.toContain('staging deploys on tuesday')
    expect(fixture.stub.inputTrust).toBe('verified')
  })

  it('withholds the facts and skips recording fact use when no turn is open', async () => {
    const fixture = await seeded()
    fixture.ctx.provide('residents', {
      get: () => ({
        charter: {
          personaPage: { spaceId: 'work' },
          capabilities: { plugins: ['@moonweaveai/orsus-experimental-tool-memory'], pluginPermissions: { '@moonweaveai/orsus-experimental-tool-memory': 'write' } },
        },
      }),
    } as never)
    const recallSpy = vi.spyOn(fixture.memory, 'compile')
    fixture.stub.token = undefined
    const result = await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'staging' })
    expect(result.isError).toBe(true)
    expect(recallSpy).toHaveBeenCalledWith(expect.objectContaining({ recordUse: false }), expect.anything())
  })
})
