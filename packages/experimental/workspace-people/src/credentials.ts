/**
 * The `credential` kind: the inventory of stored secrets, with the lab's credential actions. A row names a secret, its
 * provider, and the plugins that rely on it; it never exposes raw secret values. When `ctx.credentials` is mounted,
 * optional `secret` values are written, rotated, and unset through it without persisting secrets in workspace storage.
 * @module @moonweaveai/orsus-experimental-workspace-people/credentials
 */

import {
  EntityId, type Binding, type EntityPatch, type EntitySummary, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedTable, scopedTxTable } from '@moonweaveai/orsus-storage-domain'
import type { CredentialRecord } from './schema.ts'
import { disableBundle, type Catalog } from './plugins.ts'
import { slug } from './skills.ts'
import {
  CREDENTIAL_KIND, bump, dropPatch, entityHref, humanTitle, invalid, putPatch, resolveFromEntities, revOf,
  requireManager, spaceTableKind,
  type PeopleContext, type PeopleDomain, type PeopleEnv,
} from './support.ts'
import { withoutSecrets } from './secret-input.ts'

interface CredentialsPort {
  set(ref: string, value: string): Promise<void>
  rotate?(ref: string, value: string): Promise<unknown>
  unset(ref: string): Promise<void>
}

function credentialsOf(ctx: PeopleContext): CredentialsPort | undefined {
  const service: unknown = ctx.get('credentials' as string)
  if (typeof service !== 'object' || service === null) return undefined
  if (!('set' in service) || typeof service.set !== 'function') return undefined
  if (!('unset' in service) || typeof service.unset !== 'function') return undefined
  return service as CredentialsPort
}

const secretRef = (id: string): string => `ORSUS_CRED_${id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`

function entityOf(domain: PeopleDomain, spaceId: string, id: string, row: CredentialRecord): WorkspaceEntity {
  return {
    id: EntityId(id), rev: revOf(domain, spaceId, CREDENTIAL_KIND, id) + 1, name: row.name, provider: row.provider, usedBy: row.usedBy,
    rotatedAt: row.rotatedAt, by: row.by,
  }
}

function rowOf(domain: PeopleDomain, actor: WorkspaceActor, id: string): CredentialRecord | undefined {
  return scopedTable(domain.table('credential'), actor.spaceId).get(id)
}

function need(domain: PeopleDomain, actor: WorkspaceActor, id: string): CredentialRecord {
  const row = rowOf(domain, actor, id)
  if (row === undefined) throw invalid('credential.not-found', { id })
  return row
}

function resolveUsedBy(catalog: Catalog, spaceId: string, provider: string, explicit: readonly string[] | undefined): string[] {
  if (explicit !== undefined) return [...new Set(explicit)]
  const lower = provider.toLowerCase()
  return catalog.rows(spaceId)
    .filter(row => row.id.toLowerCase() === lower || row.id.toLowerCase() === `mcp:${lower}`)
    .map(row => row.id)
}

function summarizeCredential(entity: WorkspaceEntity): EntitySummary {
  const title = humanTitle(entity['name'], String(entity.id), 'Credential')
  const provider = typeof entity['provider'] === 'string' && entity['provider'].trim() !== ''
    ? entity['provider'].trim()
    : undefined
  return {
    title,
    ...(provider === undefined ? {} : { subtitle: provider, badge: provider }),
    icon: 'credential',
    statusTone: 'neutral',
    href: entityHref(CREDENTIAL_KIND, String(entity.id)),
  }
}

function registerCredentialActions(env: PeopleEnv, catalog: Catalog): Array<() => void> {
  const { ctx, domain } = env
  const workspace = ctx.workspaceDomain
  const sk = workspace.schemaKit
  const credentialIdField = sk.entityRef(CREDENTIAL_KIND, { aliases: ['credentialId'] })
  const createInput = sk.object({
    id: sk.optional(sk.string({ min: 1 })),
    name: sk.string({ trim: true, min: 1, max: 80, aliases: ['title'] }),
    provider: sk.string({ trim: true, min: 1, max: 80 }),
    usedBy: sk.optional(sk.array(sk.entityRef('plugin'))),
    secret: sk.optional(sk.string({ min: 1 })),
    rotatedAt: sk.optional(sk.number({ int: true, min: 0 })),
  })
  const rotateInput = sk.object({
    id: credentialIdField,
    secret: sk.optional(sk.string({ min: 1 })),
    rotatedAt: sk.optional(sk.number({ int: true, min: 0 })),
  })
  const refInput = sk.object({ id: credentialIdField })
  const target = (id: string, label: string) => ({ kind: CREDENTIAL_KIND, id: EntityId(id), label })
  const labelOf = (spaceId: string, id: string): string => (catalog.rows(spaceId).find(row => row.id === id)?.['name'] as string | undefined) ?? id
  return [
    workspace.registerAction('createCredential', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: CREDENTIAL_KIND,
      summary: 'Create a credential inventory entry and optionally store its secret.',
      input: createInput,
      withoutSecrets,
      plan(input, actor) {
        requireManager(ctx, actor)
        const wanted = input.name.toLowerCase()
        const credsTable = scopedTable(domain.table('credential'), actor.spaceId)
        if ([...credsTable.entries()].some(([, row]) => row.name.toLowerCase() === wanted)) {
          throw invalid('credential.name-taken', { name: input.name })
        }
        const catalogRows = catalog.rows(actor.spaceId)
        for (const plugin of input.usedBy ?? []) {
          if (!catalogRows.some(row => row.id === plugin)) throw invalid('plugin.not-found', { id: plugin })
        }
        const minted = { id: input.id ?? slug(input.name) }
        if (input.id === undefined) {
          for (let n = 2; credsTable.get(minted.id) !== undefined; n++) minted.id = `${slug(input.name)}-${n}`
        } else if (credsTable.get(minted.id) !== undefined) {
          throw invalid('credential.name-taken', { name: input.name })
        }
        const usedBy = resolveUsedBy(catalog, actor.spaceId, input.provider, input.usedBy)
        return {
          get target() { return target(minted.id, input.name) },
          text: { key: 'people.credential-created', params: { name: input.name } },
          async apply() {
            const creds = credentialsOf(ctx)
            if (input.secret !== undefined && creds !== undefined) {
              await creds.set(secretRef(minted.id), input.secret)
            }
            const row: CredentialRecord = {
              spaceId: actor.spaceId, name: input.name, provider: input.provider, usedBy,
              rotatedAt: input.rotatedAt ?? Date.now(), by: actor.id,
            }
            await domain.transaction((tx) => { scopedTxTable(tx.table('credential'), actor.spaceId).put(minted.id, row) })
            await bump(domain, actor.spaceId, CREDENTIAL_KIND, minted.id)
            return { value: minted.id, patches: [putPatch(CREDENTIAL_KIND, entityOf(domain, actor.spaceId, minted.id, row))] }
          },
          inverse: () => ({ action: 'deleteCredential', input: { id: minted.id } }),
        }
      },
    }),
    workspace.registerAction('rotateCredential', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: CREDENTIAL_KIND,
      summary: 'Rotate a stored credential secret and update its rotation timestamp.',
      input: rotateInput,
      withoutSecrets,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = need(domain, actor, input.id)
        return {
          target: target(input.id, before.name),
          text: { key: 'people.credential-rotated', params: { name: before.name } },
          async apply() {
            const creds = credentialsOf(ctx)
            if (input.secret !== undefined && creds !== undefined) {
              if (typeof creds.rotate === 'function') await creds.rotate(secretRef(input.id), input.secret)
              else await creds.set(secretRef(input.id), input.secret)
            }
            const row = { ...before, rotatedAt: input.rotatedAt ?? Date.now(), by: actor.id }
            await domain.transaction((tx) => { scopedTxTable(tx.table('credential'), actor.spaceId).put(input.id, row) })
            await bump(domain, actor.spaceId, CREDENTIAL_KIND, input.id)
            return { value: input.id, patches: [putPatch(CREDENTIAL_KIND, entityOf(domain, actor.spaceId, input.id, row))] }
          },
          inverse: () => ({ action: 'rotateCredential', input: { id: input.id, rotatedAt: before.rotatedAt } }),
        }
      },
    }),
    workspace.registerAction('deleteCredential', {
      managerDecides: true,
      authority: 'sensitive', actionClass: 'workforce', area: 'people', kind: CREDENTIAL_KIND,
      summary: 'Delete a credential entry and disable dependent plugins when forced.',
      input: refInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = need(domain, actor, input.id)
        const bindings: Binding[] = before.usedBy.map(plugin => ({ kind: 'plugin', id: EntityId(plugin), label: labelOf(actor.spaceId, plugin), why: 'credential' }))
        return {
          target: target(input.id, before.name),
          text: { key: 'people.credential-deleted', params: { name: before.name } },
          ask: { key: 'people.credential-delete-ask', params: { name: before.name } },
          bindings,
          async apply() {
            const patches: EntityPatch[] = []
            for (const plugin of before.usedBy) patches.push(...await disableBundle(env, actor, catalog, plugin))
            const creds = credentialsOf(ctx)
            if (creds !== undefined) await creds.unset(secretRef(input.id))
            await domain.transaction((tx) => { scopedTxTable(tx.table('credential'), actor.spaceId).delete(input.id) })
            const rev = await bump(domain, actor.spaceId, CREDENTIAL_KIND, input.id)
            return { value: input.id, patches: [dropPatch(CREDENTIAL_KIND, input.id, rev + 1), ...patches] }
          },
          inverse: () => ({
            action: 'createCredential',
            input: { id: input.id, name: before.name, provider: before.provider, usedBy: before.usedBy, rotatedAt: before.rotatedAt },
          }),
        }
      },
    }),
  ]
}

/**
 * Register the `credential` kind with `createCredential`, `rotateCredential`, and `deleteCredential`.
 * @param env - services and revision counters.
 * @param catalog - the plugin catalog that names and switches the plugins a credential is used by.
 * @returns one disposer that removes the registrations.
 */
export function registerCredentials(env: PeopleEnv, catalog: Catalog): () => void {
  const { ctx, domain } = env
  const disposers = [
    ctx.workspaceDomain.registerKind(CREDENTIAL_KIND, {
      ...spaceTableKind(
        domain.table('credential'),
        (actor, id) => rowOf(domain, actor, id),
        (id, row, spaceId) => entityOf(domain, spaceId, id, row),
      ),
      descriptor: {
        summary: 'Stored credential inventory entry (metadata only, never secret values).',
        searchableFields: ['name', 'provider'],
        summarize: summarizeCredential,
        resolveRef(query, actor) {
          const entities = [...scopedTable(domain.table('credential'), actor.spaceId).entries()]
            .map(([id, row]) => entityOf(domain, actor.spaceId, id, row))
          return resolveFromEntities(CREDENTIAL_KIND, entities, summarizeCredential, query)
        },
      },
    }),
    ...registerCredentialActions(env, catalog),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
