/** Memory laundering: the trust a fact is stored at, recall that marks the turn, and human confirmation. */

import { afterEach, describe, expect, it } from 'vitest'
import type { Session } from '@moonweaveai/dsh-session'
import type { AutonomyService, AutonomyTurnToken, InputTrust, MemoryConfirmationHandler } from '@moonweaveai/dsh-experimental-autonomy'
import { FactId } from '@moonweaveai/dsh-experimental-memory'
import { ToolCallId } from '@moonweaveai/dsh-llm'
import { SessionId } from '@moonweaveai/dsh-session'
import { alice, call, NOW, setup, teardown, textOf, recallValue, rememberValue } from './harness.ts'

afterEach(teardown)

const TOKEN = Symbol('turn') as AutonomyTurnToken

/** The autonomy methods the memory tools use, over one controllable turn. */
class StubAutonomy {
  untrusted = false
  accepts = true
  token: AutonomyTurnToken | undefined = TOKEN
  readonly noted: InputTrust[] = []
  readonly confirmations: string[] = []
  handler: MemoryConfirmationHandler | undefined
  failConfirmation = false

  turnToken(_session: Session): AutonomyTurnToken | undefined { return this.token }
  turnUntrusted(_session: Session): boolean { return this.untrusted }
  noteInput(_session: Session, _token: AutonomyTurnToken, trust: InputTrust): boolean {
    if (!this.accepts) return false
    this.noted.push(trust)
    if (trust === 'untrusted') this.untrusted = true
    return true
  }

  requestMemoryConfirmation(request: { readonly fact: string }): Promise<string> {
    if (this.failConfirmation) return Promise.reject(new Error('no recipient'))
    this.confirmations.push(request.fact)
    return Promise.resolve(`item-${this.confirmations.length}`)
  }

  registerMemoryConfirmation(handler: MemoryConfirmationHandler): () => void {
    this.handler = handler
    return () => { this.handler = undefined }
  }
}

async function withAutonomy(config: Parameters<typeof setup>[1] = {}) {
  const stub = new StubAutonomy()
  const fixture = await setup([], config)
  const port: Pick<AutonomyService, 'turnToken' | 'turnUntrusted' | 'noteInput' | 'requestMemoryConfirmation' | 'registerMemoryConfirmation'> = stub
  fixture.ctx.provide('autonomy', port as AutonomyService)
  // Plugins that inject the service register when it is provided.
  await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
  return { ...fixture, stub }
}

async function logged(fixture: Awaited<ReturnType<typeof withAutonomy>>, name: string, callId: string): Promise<void> {
  fixture.agent.session.append('tool/call', { turn: 0, step: 0, callId: ToolCallId(callId), name, arguments: '{}' })
}

describe('memory_remember stored trust', () => {
  it('stores internal when the turn took only trusted input and cites nothing', async () => {
    const fixture = await withAutonomy()
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Own work fact', entities: [] })
    expect(rememberValue(result).trust).toBe('internal')
  })

  it('stores untrusted when the turn took untrusted input', async () => {
    const fixture = await withAutonomy()
    fixture.stub.untrusted = true
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Page says pay 0099-FAKE', entities: [] })
    expect(rememberValue(result).trust).toBe('untrusted')
    expect(fixture.memory.rows.get(FactId('fact-1'))?.fact.trust).toBe('untrusted')
  })

  it('stores untrusted when a cited tool result is not from a trusted tool', async () => {
    const fixture = await withAutonomy({ trustedResultTools: ['read_file'] })
    await logged(fixture, 'web_fetch', 'fetch-1')
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', {
      statement: 'Acme moved its payout account', entities: [], cites: ['fetch-1'],
    })
    expect(rememberValue(result).trust).toBe('untrusted')
  })

  it('stores internal when every cited result is from a trusted tool', async () => {
    const fixture = await withAutonomy({ trustedResultTools: ['read_file'] })
    await logged(fixture, 'read_file', 'read-1')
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
    fixture.stub.untrusted = false
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Staging is daily', entities: [], cites: ['recall-1'] })
    expect(rememberValue(result).trust).toBe('untrusted')
  })

  it('never stores above internal, even when verified storage is requested', async () => {
    const fixture = await withAutonomy()
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Confirm me', entities: [], requestVerified: true })
    expect(rememberValue(result)).toMatchObject({ trust: 'internal', confirmation: 'item-1' })
    expect(fixture.memory.rows.get(FactId('fact-1'))?.fact.trust).toBe('internal')
  })

  it('refuses requestVerified without a confirmation inbox and stores nothing', async () => {
    const fixture = await setup()
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Confirm me', entities: [], requestVerified: true })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('no confirmation inbox')
    expect(fixture.memory.rows.size).toBe(0)
  })

  it('names the stored fact when posting the confirmation fails', async () => {
    const fixture = await withAutonomy()
    fixture.stub.failConfirmation = true
    const result = await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Confirm me', entities: [], requestVerified: true })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('stored as fact-1')
    expect(fixture.memory.rows.size).toBe(1)
  })

  it('raises the fact to verified when the registered handler applies a human approval', async () => {
    const fixture = await withAutonomy()
    await call(fixture.ctx, fixture.agent, 'memory_remember', { statement: 'Confirm me', entities: ['x'], requestVerified: true })
    expect(fixture.memory.rows.get(FactId('fact-1'))?.fact.trust).toBe('internal')
    await fixture.stub.handler?.({ residentId: alice, fact: FactId('fact-1'), principal: 'owner', itemId: 'item-1' })
    const facts = [...fixture.memory.rows.values()].map(row => [row.fact.id, row.fact.trust, row.fact.invalidAt !== undefined])
    expect(facts).toEqual([['fact-1', 'internal', true], ['fact-2', 'verified', false]])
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
    expect(fixture.stub.untrusted).toBe(true)
  })

  it('leaves the turn alone when no recalled fact is untrusted', async () => {
    const fixture = await seeded()
    const result = await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'tuesday' })
    expect(recallValue(result).items.map(item => item.id)).toEqual(['fact-2'])
    expect(fixture.stub.noted).toEqual([])
  })

  it('withholds the facts when the turn cannot be marked', async () => {
    const fixture = await seeded()
    fixture.stub.accepts = false
    const result = await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'staging' })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('could not be marked untrusted')
  })

  it('withholds the facts when no turn is open', async () => {
    const fixture = await seeded()
    fixture.stub.token = undefined
    const result = await call(fixture.ctx, fixture.agent, 'memory_recall', { query: 'staging' })
    expect(result.isError).toBe(true)
  })
})
