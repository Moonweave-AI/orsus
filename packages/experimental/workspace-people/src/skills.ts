/**
 * The `skill` kind: skills a workspace writes for its agents, stored in the people domain, with the lab's skill
 * actions. A skill that is on, not a draft, and not in the trash is also registered with the skill registry
 * (`ctx.skills`, optional) so an agent can load it by name; its assignment to agents is recorded on the row.
 * @module @moonweaveai/cantilune-experimental-workspace-people/skills
 */

import type {} from '@moonweaveai/cantilune-skill'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident'
import {
  EntityId, type EntitySummary, type SemanticField, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/cantilune-experimental-workspace-domain'
import { scopedKey, scopedTable, scopedTxTable, unscopeKey } from '@moonweaveai/cantilune-storage-domain'
import type { SkillRecord } from './schema.ts'
import { humanizePackageName } from './plugins.ts'
import {
  PERSON_KIND, SKILL_KIND, bump, entityHref, humanTitle, invalid, pageOf, putPatch, resolveFromEntities, revOf,
  type PeopleDomain, type PeopleEnv,
} from './support.ts'

/** The registry provider label and source of workspace skills. */
const PROVIDER = 'workspace-people'

const bilingualField: SemanticField<[string, string]> = {
  meta: {
    type: 'tuple<string, string>',
    required: true,
    description: 'Bilingual [zh, en] text pair.',
  },
  parse(raw, fieldName) {
    if (!Array.isArray(raw) || raw.length !== 2 || typeof raw[0] !== 'string' || typeof raw[1] !== 'string') {
      return { ok: false, message: `Field '${fieldName}' must be a [zh, en] string pair.` }
    }
    if (raw[0].length > 200 || raw[1].length > 200) {
      return { ok: false, message: `Field '${fieldName}' entries must be at most 200 characters.` }
    }
    return { ok: true, value: [raw[0], raw[1]] }
  },
}

const skillNameField: SemanticField<string | [string, string]> = {
  meta: {
    type: 'string | tuple<string, string>',
    required: true,
    aliases: ['title'],
    description: 'Skill name string or [zh, en] bilingual tuple.',
  },
  parse(raw, fieldName) {
    if (typeof raw === 'string') {
      const trimmed = raw.trim()
      if (trimmed.length < 1 || trimmed.length > 200) {
        return { ok: false, message: `Field '${fieldName}' must be 1 to 200 characters.` }
      }
      return { ok: true, value: trimmed }
    }
    return bilingualField.parse(raw, fieldName)
  },
}

/** The kebab-case id and registry name of a skill name. */
export const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x'

const bi = (value: string | readonly [string, string]): [string, string] => typeof value === 'string' ? [value, value] : [value[0], value[1]]

function entityOf(domain: PeopleDomain, spaceId: string, id: string, row: SkillRecord): WorkspaceEntity {
  return {
    id: EntityId(id), rev: revOf(domain, spaceId, SKILL_KIND, id) + 1, name: row.name, desc: row.desc,
    body: row.body, scope: row.scope, on: row.on,
    agents: row.agents, updatedAt: row.updatedAt, by: row.by,
    ...row.from === undefined ? {} : { from: row.from },
    ...row.draft === undefined ? {} : { draft: row.draft },
    ...row.trashed === undefined ? {} : { trashed: row.trashed },
  }
}

function rowOf(domain: PeopleDomain, actor: WorkspaceActor, id: string): SkillRecord | undefined {
  return scopedTable(domain.table('skill'), actor.spaceId).get(id)
}

function need(domain: PeopleDomain, actor: WorkspaceActor, id: string): SkillRecord {
  const row = rowOf(domain, actor, id)
  if (row === undefined) throw invalid('skill.not-found', { id })
  return row
}

/** Keeps the skill registry equal to the stored skills that agents may load. */
function createRegistrar({ ctx, domain }: PeopleEnv) {
  const live = new Map<string, () => void>()
  const sync = (spaceId: string, id: string): void => {
    const physicalKey = scopedKey(spaceId, id)
    live.get(physicalKey)?.()
    live.delete(physicalKey)
    const row = scopedTable(domain.table('skill'), spaceId).get(id)
    const skills = ctx.get('skills')
    if (row === undefined || skills === undefined || row.trashed === true || !row.on || row.draft === true) return
    live.set(physicalKey, skills.register({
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

function bilingualText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (Array.isArray(value)) {
    const en = typeof value[1] === 'string' ? value[1].trim() : ''
    if (en !== '') return en
    const zh = typeof value[0] === 'string' ? value[0].trim() : ''
    if (zh !== '') return zh
  }
  return undefined
}

function summarizeSkill(entity: WorkspaceEntity): EntitySummary {
  const title = humanTitle(bilingualText(entity['name']), String(entity.id), 'Skill')
  const subtitle = bilingualText(entity['desc'])
  const scope = typeof entity['scope'] === 'string' ? entity['scope'] : undefined
  const statusTone = entity['trashed'] === true
    ? 'danger'
    : entity['draft'] === true
      ? 'warning'
      : entity['on'] === true
        ? 'success'
        : 'neutral'
  return {
    title,
    ...(subtitle === undefined ? {} : { subtitle }),
    ...(scope === undefined ? {} : { badge: scope }),
    icon: 'skill',
    statusTone,
    href: entityHref(SKILL_KIND, String(entity.id)),
  }
}

function registerSkillActions(env: PeopleEnv, registrar: ReturnType<typeof createRegistrar>): Array<() => void> {
  const { ctx, domain } = env
  const workspace = ctx.workspaceDomain
  const sk = workspace.schemaKit
  const skillIdField = sk.entityRef(SKILL_KIND, { aliases: ['skillId'] })
  const sharedFields = {
    desc: sk.optional(bilingualField),
    body: sk.optional(sk.string({ max: 20000, aliases: ['content', 'markdown'] })),
    scope: sk.optional(sk.enum(['space', 'personal', 'plugin'] as const)),
    from: sk.optional(sk.string({ max: 200 })),
    on: sk.optional(sk.boolean({ aliases: ['enabled'] })),
    draft: sk.optional(sk.boolean()),
  }
  const createInput = sk.object({
    name: skillNameField,
    ...sharedFields,
    agents: sk.optional(sk.array(sk.entityRef(PERSON_KIND))),
  })
  const updateInput = sk.patchEnvelope({ id: skillIdField }, sharedFields)
  const assignInput = sk.object({
    id: skillIdField,
    agent: sk.entityRef(PERSON_KIND, { aliases: ['agentId'] }),
    assign: sk.optional(sk.boolean()),
  })
  const refInput = sk.object({ id: skillIdField })
  const target = (id: string, label: string) => ({ kind: SKILL_KIND, id: EntityId(id), label })
  const write = async (id: string, row: SkillRecord) => {
    await domain.transaction((tx) => { scopedTxTable(tx.table('skill'), row.spaceId).put(id, row) })
    await bump(domain, row.spaceId, SKILL_KIND, id)
    registrar.sync(row.spaceId, id)
    return { value: id, patches: [putPatch(SKILL_KIND, entityOf(domain, row.spaceId, id, row))] }
  }
  const mutate = (id: string, row: SkillRecord, patch: Partial<SkillRecord>, actor: WorkspaceActor) =>
    write(id, { ...row, ...patch, updatedAt: Date.now(), by: actor.id })
  return [
    workspace.registerAction('createSkill', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SKILL_KIND,
      summary: 'Create a reusable workspace skill for agents.',
      input: createInput,
      plan(input, actor) {
        const label = bi(input.name)
        const wanted = label[1].trim().toLowerCase()
        if (wanted === '') throw invalid('skill.name-empty')
        const skillsTable = scopedTable(domain.table('skill'), actor.spaceId)
        const taken = [...skillsTable.entries()].some(([, row]) => row.trashed !== true
          && row.name[1].toLowerCase() === wanted)
        if (taken) throw invalid('skill.name-taken', { name: label[1] })
        const minted = { id: slug(label[1]) }
        for (let n = 2; skillsTable.get(minted.id) !== undefined; n++) minted.id = `${slug(label[1])}-${n}`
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
    }),
    workspace.registerAction('updateSkill', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SKILL_KIND,
      summary: 'Update a workspace skill description, body, scope, or state.',
      input: updateInput,
      plan({ id, patch }, actor) {
        const before = need(domain, actor, id)
        const { from, ...rest } = patch
        const next: Partial<SkillRecord> = { ...rest }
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
    }),
    workspace.registerAction('assignSkill', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SKILL_KIND,
      summary: 'Assign or unassign a skill for a specific active agent.',
      input: assignInput,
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
    }),
    workspace.registerAction('deleteSkill', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SKILL_KIND,
      summary: 'Move a workspace skill to trash.',
      input: refInput,
      plan(input, actor) {
        const before = need(domain, actor, input.id)
        return {
          target: target(input.id, before.name[1]),
          text: { key: 'people.skill-deleted', params: { name: before.name[1] } },
          apply: () => mutate(input.id, before, { trashed: true }, actor),
          inverse: () => ({ action: 'restoreSkill', input: { id: input.id } }),
        }
      },
    }),
    workspace.registerAction('restoreSkill', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SKILL_KIND,
      summary: 'Restore a trashed workspace skill.',
      input: refInput,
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
    }),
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
  for (const [physicalKey, row] of domain.table('skill').entries()) {
    const id = unscopeKey(row.spaceId, physicalKey) ?? physicalKey
    registrar.sync(row.spaceId, id)
  }
  const disposers = [
    ctx.workspaceDomain.registerKind(SKILL_KIND, {
      descriptor: {
        summary: 'Workspace or plugin skill providing reusable instructions to agents.',
        searchableFields: ['name', 'desc', 'scope'],
        summarize: summarizeSkill,
        resolveRef(query, actor) {
          const stored = [...scopedTable(domain.table('skill'), actor.spaceId).entries()]
            .map(([id, row]) => entityOf(domain, actor.spaceId, id, row))
          const storedIds = new Set(stored.map(row => row.id))
          const builtin = (catalog?.rows() ?? []).filter(row => !storedIds.has(row.id))
          return resolveFromEntities(SKILL_KIND, [...stored, ...builtin], summarizeSkill, query, {
            extraKeys: (entity) => {
              const rawName = entity['name']
              return Array.isArray(rawName)
                ? rawName.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
                : []
            },
          })
        },
      },
      list(filter, actor) {
        const stored = [...scopedTable(domain.table('skill'), actor.spaceId).entries()]
          .map(([id, row]) => entityOf(domain, actor.spaceId, id, row))
        const storedIds = new Set(stored.map(row => row.id))
        const builtin = (catalog?.rows() ?? []).filter(row => !storedIds.has(row.id))
        return pageOf([...stored, ...builtin], filter)
      },
      get(id, actor) {
        const row = rowOf(domain, actor, id)
        if (row !== undefined) return entityOf(domain, actor.spaceId, id, row)
        return catalog?.rows().find(item => item.id === id)
      },
    }),
    ...registerSkillActions(env, registrar),
    registrar.dispose,
  ]
  return () => { for (const dispose of disposers) dispose() }
}
