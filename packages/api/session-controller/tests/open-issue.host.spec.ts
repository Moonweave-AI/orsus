/** What a stored conversation is missing: its agent, its folder, or its model. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { RemoteError } from '@moonweaveai/orsus-typert-protocol'
import type { SessionId } from '@moonweaveai/orsus-session'
import { ApiSessionAgentController } from '../src/agent.ts'
import { sessionOpenIssue } from '../src/open-issue.ts'

let folder: string
beforeAll(async () => { folder = await mkdtemp(join(tmpdir(), 'orsus-open-issue-')) })
afterAll(async () => { await rm(folder, { recursive: true, force: true }) })

interface Stored {
  readonly cwd: string
  readonly preset?: string
  readonly model?: string
  readonly events?: readonly { type: string }[]
  readonly running?: boolean
}

function host(stored: Stored): Context {
  const services: Record<string, unknown> = {
    agents: { get: () => stored.running === true ? {} : undefined },
    agentPresets: {
      resolve: async (id: string) => {
        if (id !== 'standard') throw new RemoteError('agent-preset/not-found', 'unknown', { agentPreset: id, available: [] })
        return { id }
      },
    },
  }
  return {
    get: (name: string) => services[name],
    llm: { listProviders: () => [{ id: 'p' }], listModels: async () => [{ id: 'm' }] },
    sessionQuery: {
      observeSession: async () => ({
        header: { cwd: stored.cwd },
        events: stored.events ?? [],
        projections: { values: {
          agentPreset: stored.preset ?? 'standard',
          modelSelection: { lastUsed: null, next: { provider: 'p', model: stored.model ?? 'm' } },
        } },
        [Symbol.dispose]() {},
      }),
    },
  } as never
}

const read = (stored: Stored) => sessionOpenIssue(host(stored), 'old' as SessionId)

describe('a stored conversation that cannot continue as it is', () => {
  it('reports nothing when everything it names is still there', async () => {
    await expect(read({ cwd: folder })).resolves.toBeNull()
  })

  it('names a deleted folder by its last segment, also when Windows wrote the path', async () => {
    await expect(read({ cwd: join(folder, 'gone') })).resolves.toEqual({ kind: 'folder', name: 'gone' })
    await expect(read({ cwd: 'C:\\Users\\me\\Site' })).resolves.toEqual({ kind: 'folder', name: 'Site' })
  })

  it('leaves the folder of a conversation bound to another machine alone', async () => {
    await expect(read({ cwd: '/remote/only', events: [{ type: 'environment/bound' }] })).resolves.toBeNull()
  })

  it('reports a removed agent before anything else, then a model no provider offers', async () => {
    await expect(read({ cwd: join(folder, 'gone'), preset: 'removed' })).resolves.toEqual({ kind: 'agent' })
    await expect(read({ cwd: folder, model: 'retired' })).resolves.toEqual({ kind: 'model', name: 'retired' })
  })
})

describe('choosing another agent for a stored conversation', () => {
  it('does not report a removed preset while the conversation still runs on it', async () => {
    await expect(read({ cwd: folder, preset: 'removed', running: true })).resolves.toBeNull()
  })

  it('leaves the log of an archived conversation alone', async () => {
    const observeSession = vi.fn()
    const controller = {
      inOrder: (_id: SessionId, operation: () => Promise<void>) => operation(),
      ctx: {
        sessions: { assertUse() {} },
        agents: { get: () => undefined },
        get: () => ({ archivedSessionIds: ['old'] }),
        sessionQuery: { observeSession },
      },
    }
    await expect(ApiSessionAgentController.prototype.replaceMissingPreset.call(
      controller as never, 'old' as SessionId, 'standard',
    )).rejects.toMatchObject({ code: 'session/agent-busy', details: { reason: 'archived' } })
    expect(observeSession).not.toHaveBeenCalled()
  })
})
