/* oxlint-disable @stylistic/max-len -- one-line fixtures */
/** Shared fixtures of the People component tests: a model, a scripted controller, and an English translator. */
import { screen } from '@testing-library/react'
import { vi } from 'vitest'
import { brandString } from '@moonweaveai/orsus-brand'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { ActivityRead, OrgController, OrgModel, Outcome } from '../src/client/controller.ts'
import { en, type PeopleKey, type PeopleT } from '../src/client/locales.ts'
import type { PersonEntity, RoleEntity, TeamEntity } from '../src/client/types.ts'

const base = { rev: 1 } as const
const eid = (value: string): EntityId => brandString<EntityId>(value)

export const people: readonly PersonEntity[] = [
  { ...base, id: eid('yuki'), kind: 'human', name: 'Yuki Lin', status: 'active', title: 'Founder', email: 'yuki@acme.co' },
  { ...base, id: eid('ming'), kind: 'human', name: 'Ming', status: 'active', roleId: 'r-design' },
  { ...base, id: eid('jo'), kind: 'human', name: 'Jo', status: 'invited' },
  { ...base, id: eid('scout'), kind: 'agent', name: 'Scout', status: 'active', roleId: 'r-research', model: 'p/sonnet', about: 'Checks prices', autonomy: 'full', perms: { files: 'write', web: 'read', shell: 'off' }, duties: [{ id: 'd1', text: 'Weekly brief', cadence: 'weekly', on: true }] },
  { ...base, id: eid('relay'), kind: 'agent', name: 'Relay', status: 'active', model: 'p/haiku', autonomy: null },
  { ...base, id: eid('pixel'), kind: 'agent', name: 'Pixel', status: 'retired', model: 'p/haiku', paused: true },
]

export const teams: readonly TeamEntity[] = [
  { ...base, id: eid('product'), name: 'Product', purpose: '', owner: 'yuki' },
  { ...base, id: eid('growth'), name: 'Growth', purpose: '', owner: 'yuki' },
]

export const roles: readonly RoleEntity[] = [
  { ...base, id: eid('r-design'), name: 'Designer', team: 'product', desc: 'Design work', holder: 'ming' },
  { ...base, id: eid('r-research'), name: 'Researcher', team: 'growth', desc: '', holder: 'scout' },
  { ...base, id: eid('r-release'), name: 'Release captain', team: 'product', desc: '' },
]

export const model: OrgModel = {
  status: 'ready', people, teams, roles, online: true,
  modelOptions: [
    { id: 'p/sonnet', label: 'p/sonnet', provider: 'p' },
    { id: 'p/opus', label: 'p/opus', provider: 'p' },
  ],
  defaultModel: 'p/sonnet',
  allowances: [
    { ...base, id: eid('al1'), agent: 'scout', capability: 'shell.run', scope: 'repo', status: 'active', createdAt: 1, uses: 3 },
    { ...base, id: eid('al2'), agent: 'scout', capability: 'old', scope: 'repo', status: 'revoked', createdAt: 1, uses: 0 },
  ],
}

/** English translator over the real dictionary with `{param}` expansion. */
export const t: PeopleT = (key: PeopleKey, params) => ((en as Record<string, string>)[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? ''))

export const applied: Outcome = { ok: true, value: null }

/**
 * Heading text of the page's detail panel.
 * @returns the panel's text content.
 */
export const detailText = (): string => screen.getByRole('complementary', { name: en['title'] }).textContent ?? ''

/** `useSignedInName` of the renderer for a viewer without an explicit sign-in, unless a name is given. */
export const useSignedInNameOf = (name: string | null = null) => <T,>(select: (state: string | null) => T): T => select(name)

/** Controller whose commands resolve `applied` unless a test replaces them. */
export function controller(overrides: Partial<Record<keyof OrgController, unknown>> = {}) {
  const read: ActivityRead = { ok: true, items: [], nextCursor: null }
  const fake = {
    assign: vi.fn(async () => applied), createAgent: vi.fn(async () => applied), retire: vi.fn(async () => applied), restore: vi.fn(async () => applied),
    purge: vi.fn(async () => applied), setAutonomy: vi.fn(async () => applied), setAccess: vi.fn(async () => applied), updateAgent: vi.fn(async () => applied), renameAgent: vi.fn(async () => applied), saveAgentProfile: vi.fn(async () => applied), setAgentEnvironment: vi.fn(async () => applied),
    revokeAllowance: vi.fn(async () => applied), createRole: vi.fn(async () => applied), updateRole: vi.fn(async () => applied), deleteRole: vi.fn(async () => applied),
    createTeam: vi.fn(async () => applied), renameTeam: vi.fn(async () => applied), setTeamOwner: vi.fn(async () => applied), deleteTeam: vi.fn(async () => applied),
    invite: vi.fn(async () => ({ ok: true, value: { id: 'x', tempPassword: 'pw-1' } })), activity: vi.fn(async () => read), reload: vi.fn(), onPersonAction: vi.fn(() => () => {}),
    ...overrides,
  }
  return fake as never as OrgController & typeof fake
}

/** `useModel` of the renderer: applies the selector to a fixed model. */
export const useModelOf = (value: OrgModel = model) => <T,>(select: (state: OrgModel) => T): T => select(value)
