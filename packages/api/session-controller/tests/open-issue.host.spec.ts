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
  readonly events?: readonly { type: string; data?: unknown }[]
  readonly running?: boolean
  /** Last event the saved summary has folded, and the last one the log holds. */
  readonly recorded?: number
  readonly cursor?: number
  readonly live?: boolean
  /** Whether the running Session came back with fewer events than its summary had folded. */
  readonly resumedShort?: boolean
}

function host(stored: Stored): Context {
  const services: Record<string, unknown> = {
    ...stored.recorded === undefined ? {} : {
      sessionProjectionCache: { recordedThrough: () => stored.recorded, resumedShort: () => stored.resumedShort === true },
    },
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
        source: stored.live === true ? 'live' : 'prepared',
        cursor: stored.cursor ?? -1,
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

  it('keeps a legacy SSH conversation clear of false folder issues after a same-world Host overwrite, but flags an orphan Host-bound path', async () => {
    await expect(read({
      cwd: '/mnt/data2/webapp',
      events: [
        {
          type: 'environment/bound',
          data: { provider: 'ssh', isolation: 'remote', workspacePath: '/mnt/data2/webapp', owner: { kind: 'ssh-profile', id: 'gpu-1' } },
        },
        {
          type: 'environment/bound',
          data: { provider: 'host', isolation: 'same-world', workspacePath: '/mnt/data2/webapp', owner: { kind: 'project', id: '@host' } },
        },
      ],
    })).resolves.toBeNull()

    await expect(read({
      cwd: '/mnt/data2/orphan',
      events: [
        {
          type: 'environment/bound',
          data: { provider: 'host', isolation: 'same-world', workspacePath: '/mnt/data2/orphan', owner: { kind: 'project', id: '@host' } },
        },
      ],
    })).resolves.toEqual({ kind: 'folder', name: 'orphan' })
  })

  it('reports a removed agent before anything else, then a model no provider offers', async () => {
    await expect(read({ cwd: join(folder, 'gone'), preset: 'removed' })).resolves.toEqual({ kind: 'agent' })
    await expect(read({ cwd: folder, model: 'retired' })).resolves.toEqual({ kind: 'model', name: 'retired' })
  })
})

describe('a stored conversation whose end is gone', () => {
  it('is reported when events were stored after the last one the log holds', async () => {
    await expect(read({ cwd: folder, recorded: 9, cursor: 4 })).resolves.toEqual({ kind: 'shortened' })
    await expect(read({ cwd: folder, recorded: 4, cursor: 4 })).resolves.toBeNull()
    await expect(read({ cwd: folder, recorded: 2, cursor: 4 })).resolves.toBeNull()
  })

  it('is judged from its return while the conversation runs, and comes after what blocks it', async () => {
    await expect(read({ cwd: folder, recorded: 9, cursor: 4, live: true })).resolves.toBeNull()
    await expect(read({ cwd: folder, recorded: 4, cursor: 4, live: true, resumedShort: true })).resolves.toEqual({ kind: 'shortened' })
    await expect(read({ cwd: folder, recorded: 9, cursor: 4, model: 'retired' })).resolves.toEqual({ kind: 'model', name: 'retired' })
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
