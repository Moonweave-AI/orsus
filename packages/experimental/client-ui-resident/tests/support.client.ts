/** Shared fixtures and a scripted Remote port for the agent page specs. */
import { vi } from 'vitest'
import { RemoteError, type RemoteFailure, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { PluginCatalog, ResidentProfileView } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { AllowanceView } from '@moonweaveai/dsh-experimental-autonomy/types'
import type { AllowancePort, ModelChoices, ResidentProfilePort, ResidentRolePort } from '../src/client/port.ts'

export const RESIDENT = 'res-1'

const AUTONOMY: ResidentProfileView['autonomy'] = {
  'read': 3, 'write-domain': 2, 'task': 2, 'message-agent': 2, 'message-human': 1,
  'external-send': 2, 'merge-deploy': 0, 'spend': 0, 'workforce': 0,
}

export const CONFIG = { model: 'provider/model', systemPrompt: 'Summarize metrics.', pluginPermissions: { files: 'ask' as const } }

export function profile(patch: Partial<ResidentProfileView> = {}): ResidentProfileView {
  return {
    residentId: RESIDENT,
    name: 'Analyst',
    state: 'active',
    status: 'active',
    roles: [],
    canManage: true,
    revision: 3,
    config: CONFIG,
    charter: {
      residentId: RESIDENT, revision: 3, role: { title: 'Data analyst' }, purpose: 'Summarize weekly metrics',
      domains: [], accountabilities: [], duties: [], autonomy: AUTONOMY, budget: {}, scopes: [], escalation: [], quietHours: [],
      presetId: 'default', personaPage: { spaceId: 's', pageId: 'p' }, kpis: [],
    },
    duties: [],
    autonomy: AUTONOMY,
    threads: [{
      residentId: RESIDENT, topicKey: 'main', sessionId: 'sess-1', kind: 'main', state: 'open', lastActivityAt: 1_700_000_000_000,
    }],
    ...patch,
  }
}

export const CATALOG: PluginCatalog = {
  presetId: 'default',
  plugins: [
    { id: 'files', kind: 'preset', label: 'files', readTools: ['read_file'], writeTools: ['write_file'], permissions: ['read', 'ask'], risky: true, dataDestinations: [] },
    { id: 'search', kind: 'host', label: 'search', readTools: ['search'], writeTools: [], permissions: ['read'], risky: false, dataDestinations: [] },
  ],
  unavailable: [{ id: 'mcp:docs', kind: 'mcp', reason: 'mcp-not-connected' }],
  presets: [],
}

export const MODELS: ModelChoices = {
  default: 'provider/model',
  options: [{ id: 'provider/model', label: 'Provider · Model A' }, { id: 'provider/other', label: 'Provider · Model B' }],
}

export const resolveText = (text: string | { readonly en: string }): string => typeof text === 'string' ? text : text.en

export const loadModels = (): Promise<ModelChoices> => Promise.resolve(MODELS)

export function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

export function fail(error: RemoteFailure): RemoteResult<never> {
  return { ok: false, error }
}

export const conflict = (): RemoteResult<never> => fail(new RemoteError(
  'resident-profile/revision-conflict', 'stale', { residentId: RESIDENT, expectedRevision: 3, currentRevision: 4 },
))

/** A port whose methods are spies; an override replaces the default answer and stays a spy. */
export function port(patch: Partial<ResidentProfilePort> = {}) {
  const method = <K extends keyof Required<ResidentProfilePort>>(name: K, fallback: Required<ResidentProfilePort>[K]) =>
    vi.fn<Required<ResidentProfilePort>[K]>(patch[name] ?? fallback)
  return {
    getProfile: method('getProfile', () => Promise.resolve(ok(profile()))),
    pluginCatalog: method('pluginCatalog', () => Promise.resolve(ok(CATALOG))),
    listRoster: method('listRoster', () => Promise.resolve(ok({ humans: [], agents: [], canManage: true }))),
    createAgent: method('createAgent', () => Promise.resolve(ok({ residentId: 'res-new', personaPageId: 'p', revision: 1 }))),
    updateAgent: method('updateAgent', () => Promise.resolve(ok({ residentId: RESIDENT, revision: 4 }))),
    archiveAgent: method('archiveAgent', () => Promise.resolve(ok({ residentId: RESIDENT, status: 'archived' as const, revoked: [] }))),
    restoreAgent: method('restoreAgent', () => Promise.resolve(ok({ residentId: RESIDENT, status: 'active' as const, revision: 3, regrant: [] }))),
    setPaused: method('setPaused', () => Promise.resolve(ok({ paused: true }))),
    openThread: method('openThread', () => Promise.resolve(ok({ sessionId: 'sess-1' }))),
  }
}

/** A chart with one vacant and one held role. */
export function rolePort() {
  return {
    getChart: vi.fn<ResidentRolePort['getChart']>(() => Promise.resolve(ok({
      circles: [{ name: 'Growth', roles: [
        { id: 'role-free', name: 'Analyst', filled: false }, { id: 'role-held', name: 'Lead', filled: true },
      ] }],
    }))),
    assign: vi.fn<ResidentRolePort['assign']>(() => Promise.resolve(ok({}))),
    endAssignment: vi.fn<ResidentRolePort['endAssignment']>(() => Promise.resolve(ok({}))),
  }
}

/** One active allowance of the test agent. */
export function allowance(patch: Partial<Omit<AllowanceView, 'id'>> & { readonly id?: string } = {}): AllowanceView {
  return {
    id: 'al-1', scope: 'session', residentId: RESIDENT, toolName: 'bash', matcher: { kind: 'any' }, createdAt: 1_700_000_000_000,
    expiresAt: 1_700_003_600_000, grantedBy: 'alice', approvalRef: 'item-1', uses: 0, status: 'active', agentName: 'Analyst', ...patch,
  } as AllowanceView
}

/** An allowance port whose methods are spies over a mutable list. */
export function allowancePort(initial: readonly AllowanceView[] = [allowance()]) {
  let rows = [...initial]
  return {
    list: vi.fn<AllowancePort['list']>(() => Promise.resolve(ok(rows))),
    revoke: vi.fn<AllowancePort['revoke']>((request) => {
      const found = rows.find(row => row.id === request.id) as AllowanceView
      rows = rows.filter(row => row.id !== request.id)
      return Promise.resolve(ok({ ...found, status: 'revoked' as const }))
    }),
  }
}
