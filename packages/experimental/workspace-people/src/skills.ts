/**
 * The `skill` kind: skills a workspace writes for its agents, stored in the people domain, with the lab's skill
 * actions. A skill that is on, not a draft, and not in the trash is also registered with the skill registry
 * (`ctx.skills`, optional) so an agent can load it by name; its assignment to agents is recorded on the row.
 * @module @moonweaveai/dsh-experimental-workspace-people/skills
 */

import { z } from 'zod'
import type {} from '@moonweaveai/dsh-skill'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident'
import {
  EntityId, type ActionDefinition, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import type { SkillRecord } from './schema.ts'
import { humanizePackageName } from './plugins.ts'
import { SKILL_KIND, bump, invalid, pageOf, putPatch, revOf, type PeopleDomain, type PeopleEnv } from './support.ts'

/** The registry provider label and source of workspace skills. */
const PROVIDER = 'workspace-people'
const bilingual = z.tuple([z.string().max(200), z.string().max(200)])
const name = z.union([z.string().trim().min(1).max(200), bilingual])
const fields = {
  desc: bilingual.optional(),
  body: z.string().max(20000).optional(),
  scope: z.enum(['space', 'personal', 'plugin']).optional(),
  /** Plugin a plugin-scoped skill ships with; empty clears it. */
  from: z.string().max(200).optional(),
  on: z.boolean().optional(),
  draft: z.boolean().optional(),
}
const createInput = z.object({ name, ...fields, agents: z.array(z.string().min(1)).optional() })
const updateInput = z.object({ id: z.string().min(1), ...fields })
const assignInput = z.object({ id: z.string().min(1), agent: z.string().min(1), assign: z.boolean().optional() })
const refInput = z.object({ id: z.string().min(1) })

/** The kebab-case id and registry name of a skill name. */
export const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x'

const bi = (value: string | readonly [string, string]): [string, string] => typeof value === 'string' ? [value, value] : [value[0], value[1]]

function entityOf(domain: PeopleDomain, id: string, row: SkillRecord): WorkspaceEntity {
  return {
    id: EntityId(id), rev: revOf(domain, SKILL_KIND, id) + 1, name: row.name, desc: row.desc, body: row.body, scope: row.scope, on: row.on,
    agents: row.agents, updatedAt: row.updatedAt, by: row.by,
    ...row.from === undefined ? {} : { from: row.from },
    ...row.draft === undefined ? {} : { draft: row.draft },
    ...row.trashed === undefined ? {} : { trashed: row.trashed },
  }
}

function rowOf(domain: PeopleDomain, actor: WorkspaceActor, id: string): SkillRecord | undefined {
  const row = domain.table('skill').get(id)
  return row?.spaceId === actor.spaceId ? row : undefined
}

function need(domain: PeopleDomain, actor: WorkspaceActor, id: string): SkillRecord {
  const row = rowOf(domain, actor, id)
  if (row === undefined) throw invalid('skill.not-found', { id })
  return row
}

/** Keeps the skill registry equal to the stored skills that agents may load. */
function createRegistrar({ ctx, domain }: PeopleEnv) {
  const live = new Map<string, () => void>()
  const sync = (id: string): void => {
    live.get(id)?.()
    live.delete(id)
    const row = domain.table('skill').get(id)
    const skills = ctx.get('skills')
    if (row === undefined || skills === undefined || row.trashed === true || !row.on || row.draft === true) return
    live.set(id, skills.register({
      name: slug(row.name[1]), description: row.desc[1], content: row.body, source: PROVIDER, provider: PROVIDER,
    }))
  }
  return {
    sync,
    dispose: () => { for (const dispose of live.values()) dispose(); live.clear() },
  }
}

/** The skill fields an update changes, as they stand now, so the inverse can write them back. */
function priorOf(row: SkillRecord, keys: readonly string[]): Record<string, string | boolean | [string, string]> {
  const held: Record<string, string | boolean | [string, string]> = {
    desc: row.desc, body: row.body, scope: row.scope, from: row.from ?? '', on: row.on, draft: row.draft ?? false,
  }
  return Object.fromEntries(keys.map(key => [key, held[key] as string | boolean | [string, string]]))
}

function registerSkillActions(env: PeopleEnv, registrar: ReturnType<typeof createRegistrar>): Array<() => void> {
  const { ctx, domain } = env
  const workspace = ctx.workspaceDomain
  const target = (id: string, label: string) => ({ kind: SKILL_KIND, id: EntityId(id), label })
  const write = async (id: string, row: SkillRecord) => {
    await domain.transaction((tx) => { tx.table('skill').put(id, row) })
    await bump(domain, SKILL_KIND, id)
    registrar.sync(id)
    return { value: id, patches: [putPatch(SKILL_KIND, entityOf(domain, id, row))] }
  }
  const mutate = (id: string, row: SkillRecord, patch: Partial<SkillRecord>, actor: WorkspaceActor) =>
    write(id, { ...row, ...patch, updatedAt: Date.now(), by: actor.id })
  return [
    workspace.registerAction('createSkill', {
      authority: 'routine', actionClass: 'workforce', input: createInput,
      plan(input, actor) {
        const label = bi(input.name)
        const wanted = label[1].trim().toLowerCase()
        if (wanted === '') throw invalid('skill.name-empty')
        const taken = [...domain.table('skill').entries()].some(([, row]) => row.spaceId === actor.spaceId && row.trashed !== true
          && row.name[1].toLowerCase() === wanted)
        if (taken) throw invalid('skill.name-taken', { name: label[1] })
        const minted = { id: slug(label[1]) }
        for (let n = 2; domain.table('skill').get(minted.id) !== undefined; n++) minted.id = `${slug(label[1])}-${n}`
        return {
          get target() { return target(minted.id, label[1]) },
          text: { key: 'people.skill-created', params: { name: label[1] } },
          apply: () => write(minted.id, {
            spaceId: actor.spaceId, name: label, desc: input.desc ?? ['', ''], body: input.body ?? '', scope: input.scope ?? 'space',
            on: input.on ?? true, agents: [...new Set(input.agents ?? [])], updatedAt: Date.now(), by: actor.id,
            ...input.from === undefined || input.from === '' ? {} : { from: input.from },
            ...input.draft === undefined ? {} : { draft: input.draft },
          }),
          inverse: () => ({ action: 'deleteSkill', input: { id: minted.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createInput>>),
    workspace.registerAction('updateSkill', {
      authority: 'routine', actionClass: 'workforce', input: updateInput,
      plan({ id, ...patch }, actor) {
        const before = need(domain, actor, id)
        const { from, ...rest } = patch
        const next: Partial<SkillRecord> = { ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)) }
        const clearsFrom = from === ''
        if (from !== undefined && !clearsFrom) next.from = from
        const keys = Object.keys(patch).filter(key => patch[key as keyof typeof patch] !== undefined)
        return {
          target: target(id, before.name[1]),
          text: { key: 'people.skill-updated', params: { name: before.name[1] } },
          apply: () => {
            const row = { ...before, ...next }
            if (clearsFrom) delete row.from
            return write(id, { ...row, updatedAt: Date.now(), by: actor.id })
          },
          inverse: () => ({ action: 'updateSkill', input: { id, ...priorOf(before, keys) } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof updateInput>>),
    workspace.registerAction('assignSkill', {
      authority: 'routine', actionClass: 'workforce', input: assignInput,
      plan(input, actor) {
        const before = need(domain, actor, input.id)
        const agent = ctx.residents.get(ResidentId(input.agent))
        if (agent === undefined || agent.state === 'archived' || agent.charter.personaPage.spaceId !== actor.spaceId) {
          throw invalid('person.not-found', { id: input.agent })
        }
        const assign = input.assign !== false
        const held = before.agents.includes(input.agent)
        return {
          target: target(input.id, before.name[1]),
          text: { key: assign ? 'people.skill-assigned' : 'people.skill-unassigned', params: { name: before.name[1], agent: agent.name } },
          apply: () => mutate(input.id, before, {
            agents: assign ? [...new Set([...before.agents, input.agent])] : before.agents.filter(id => id !== input.agent),
          }, actor),
          inverse: () => ({ action: 'assignSkill', input: { id: input.id, agent: input.agent, assign: held } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof assignInput>>),
    workspace.registerAction('deleteSkill', {
      authority: 'routine', actionClass: 'workforce', input: refInput,
      plan(input, actor) {
        const before = need(domain, actor, input.id)
        return {
          target: target(input.id, before.name[1]),
          text: { key: 'people.skill-deleted', params: { name: before.name[1] } },
          apply: () => mutate(input.id, before, { trashed: true }, actor),
          inverse: () => ({ action: 'restoreSkill', input: { id: input.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof refInput>>),
    workspace.registerAction('restoreSkill', {
      authority: 'routine', actionClass: 'workforce', input: refInput,
      plan(input, actor) {
        const before = need(domain, actor, input.id)
        return {
          target: target(input.id, before.name[1]),
          text: { key: 'people.skill-restored', params: { name: before.name[1] } },
          apply: async () => {
            const { trashed: _trashed, ...kept } = before
            return await write(input.id, { ...kept, updatedAt: Date.now(), by: actor.id })
          },
          inverse: () => ({ action: 'deleteSkill', input: { id: input.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof refInput>>),
  ]
}

/** Snapshot of built-in and plugin-provided skills from `ctx.skills`. */
export interface SkillCatalog {
  /** Re-read `ctx.skills.list()` and replace the snapshot. */
  refresh(): Promise<void>
  /** Built-in/plugin skills (`scope: 'plugin'`), excluding workspace-people's own stored skills. */
  rows(): readonly WorkspaceEntity[]
}

/**
 * Load built-in and plugin skills from `ctx.skills` for synchronous merging into `query('skill')`.
 * @param env - Host services and storage domain.
 * @returns the skill catalog snapshot.
 */
export async function loadSkillCatalog({ ctx }: PeopleEnv): Promise<SkillCatalog> {
  let pluginSkills: WorkspaceEntity[] = []
  const catalog: SkillCatalog = {
    async refresh() {
      const skills = ctx.get('skills')
      const listed = typeof skills?.list === 'function' ? await skills.list() : []
      pluginSkills = listed
        .filter(summary => summary.provider !== PROVIDER)
        .map((summary): WorkspaceEntity => ({
          id: EntityId(summary.name),
          rev: 1,
          name: [summary.name, summary.name],
          desc: [summary.description, summary.description],
          body: summary.whenToUse ?? '',
          scope: 'plugin',
          from: humanizePackageName(summary.provider),
          on: true,
          agents: [],
          updatedAt: 0,
          by: 'system',
        }))
    },
    rows: () => pluginSkills,
  }
  await catalog.refresh()
  return catalog
}

/**
 * Register the `skill` kind with `createSkill`, `updateSkill`, `assignSkill`, `deleteSkill`, and `restoreSkill`, and
 * register the stored skills with the skill registry.
 * @param env - services and revision counters.
 * @param catalog - optional built-in/plugin skill catalog from {@link loadSkillCatalog}.
 * @returns one disposer that removes the registrations and the registry entries.
 */
export function registerSkills(env: PeopleEnv, catalog?: SkillCatalog): () => void {
  const { ctx, domain } = env
  const registrar = createRegistrar(env)
  for (const [id] of domain.table('skill').entries()) registrar.sync(id)
  const disposers = [
    ctx.workspaceDomain.registerKind(SKILL_KIND, {
      list(filter, actor) {
        const stored = [...domain.table('skill').entries()]
          .filter(([, row]) => row.spaceId === actor.spaceId)
          .map(([id, row]) => entityOf(domain, id, row))
        const storedIds = new Set(stored.map(row => row.id))
        const builtin = (catalog?.rows() ?? []).filter(row => !storedIds.has(row.id))
        return pageOf([...stored, ...builtin], filter)
      },
      get(id, actor) {
        const row = rowOf(domain, actor, id)
        if (row !== undefined) return entityOf(domain, id, row)
        return catalog?.rows().find(item => item.id === id)
      },
    }),
    ...registerSkillActions(env, registrar),
    registrar.dispose,
  ]
  return () => { for (const dispose of disposers) dispose() }
}
