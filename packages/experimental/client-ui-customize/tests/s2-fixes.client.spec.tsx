// @vitest-environment jsdom
/** Regression tests for S2 client-ui-customize fixes: grant scope labels and setAgentEnvironment schema contract. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { en } from '../src/client/locales.ts'
import { AgentsSettings } from '../src/client/Settings.tsx'
import { SettingsController, type SettingsModel } from '../src/client/settings-controller.ts'
import type { EnvironmentSection } from '../src/client/types.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const t = makeTranslate(en)

describe('S2 client-ui-customize fixes', () => {
  it('renders Always allow, 1 hour, and This session accurately for grant scopes', () => {
    const model: SettingsModel = {
      status: 'ready',
      online: true,
      space: { id: EntityId('sp1'), rev: 1, name: 'Acme', status: 'active', members: 2, defaultAutonomy: 'auto' },
      defaultAutonomy: 'auto',
      credentials: [],
      allowances: [
        { id: EntityId('g-always'), rev: 1, agent: 'a1', capability: 'shell.run', scope: 'always', by: 'u', createdAt: 1, status: 'active', uses: 2 },
        { id: EntityId('g-hour'), rev: 1, agent: 'a1', capability: 'web.fetch', scope: 'hour', by: 'u', createdAt: 1, expiresAt: Date.now() + 600_000, status: 'active', uses: 1 },
        { id: EntityId('g-session'), rev: 1, agent: 'a1', capability: 'fs.write', scope: 'session', createdAt: 1, status: 'active', uses: 0 },
      ],
      agents: [{ id: 'a1', name: 'Atlas', autonomy: null }],
      retiredAgents: [],
      humans: [],
      members: [],
      plugins: new Map(),
      people: new Map([['u', 'Chika'], ['a1', 'Atlas']]),
    }
    const ok = async () => ({ ok: true as const, value: 'x' })
    const commands = {
      reload: vi.fn(),
      setAutonomy: vi.fn(ok),
      setDefaultAutonomy: vi.fn(ok),
      setAgentEnvironment: vi.fn(ok),
      revokeAllowance: vi.fn(ok),
      restoreAgent: vi.fn(ok),
    }

    render(<AgentsSettings t={t} useModel={sel => sel(model)} commands={commands as never} />)
    expect(screen.getByText(/Always allow/)).toBeTruthy()
    expect(screen.getByText(/1 hour/)).toBeTruthy()
    expect(screen.getByText(/This session/)).toBeTruthy()
    expect(screen.getByText(/This session.*approver unknown/)).toBeTruthy()
    expect(screen.getAllByText(/by Chika/)).toHaveLength(2)
  })

  it('matches workspace-people setAgentEnvironment schema contract for all EnvironmentSection payloads', async () => {
    const act = vi.fn<
      (
        action: string,
        input: { readonly agent: string; readonly environment: EnvironmentSection | null },
      ) => Promise<{ readonly ok: true; readonly value: string }>
    >(async () => ({ ok: true as const, value: 'a1' }))
    const store = {
      act,
      view: () => ({ status: 'ready', items: [], byId: new Map() }),
      getSnapshot: () => ({ link: 'live', kinds: {} }),
      subscribe: () => () => {},
      load: vi.fn(),
      refetch: vi.fn(),
    }
    const controller = new SettingsController(store as never)

    const validModes = new Set(['host', 'own', 'project', 'ephemeral'])
    const validPostures = new Set(['offline', 'restricted', 'balanced', 'open'])
    const isValidEnvironmentPayload = (value: EnvironmentSection | null): boolean => {
      if (value === null) return true
      if (!validModes.has(value.mode)) return false
      if (value.request !== undefined) {
        const { network, resources } = value.request
        if (network?.posture !== undefined && !validPostures.has(network.posture)) return false
        if (resources?.cpus !== undefined && !(resources.cpus > 0)) return false
        if (resources?.memoryMiB !== undefined && !(resources.memoryMiB > 0)) return false
      }
      return true
    }

    const samples: readonly (EnvironmentSection | null)[] = [
      null,
      { mode: 'host' },
      { mode: 'own', request: { provider: 'ssh', network: { posture: 'balanced' } } },
      { mode: 'ephemeral', request: { image: 'ubuntu:24.04', resources: { cpus: 2, memoryMiB: 2048 } } },
    ]
    for (const sample of samples) {
      await controller.setAgentEnvironment('a1', sample)
      const lastCall = act.mock.calls.at(-1)
      expect(lastCall).toBeDefined()
      if (lastCall === undefined) throw new Error('Expected store.act to have been called')
      expect(lastCall[0]).toBe('setAgentEnvironment')
      expect(lastCall[1].agent).toBe('a1')
      expect(lastCall[1].environment).toEqual(sample)
      expect(isValidEnvironmentPayload(lastCall[1].environment)).toBe(true)
    }
  })
})
