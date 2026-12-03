/**
 * The `credential` kind: the inventory of stored secrets, with the lab's credential actions. A row names a secret, its
 * provider, and the plugins that rely on it; it never exposes raw secret values. When `ctx.credentials` is mounted,
 * optional `secret` values are written, rotated, and unset through it without persisting secrets in workspace storage.
 * @module @moonweaveai/dsh-experimental-workspace-people/credentials
 */

import { z } from 'zod'
import {
  EntityId, type ActionDefinition, type Binding, type EntityPatch, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import type { CredentialRecord } from './schema.ts'
import { disableBundle, type Catalog } from './plugins.ts'
import { slug } from './skills.ts'
import {
  CREDENTIAL_KIND, bump, dropPatch, invalid, putPatch, revOf, spaceTableKind, type PeopleContext, type PeopleDomain, type PeopleEnv,
} from './support.ts'

const createInput = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(80),
  provider: z.string().trim().min(1).max(80),
  usedBy: z.array(z.string().min(1)).optional(),
  secret: z.string().min(1).optional(),
  rotatedAt: z.number().int().nonnegative().optional(),
})
const rotateInput = z.object({
  id: z.string().min(1),
  secret: z.string().min(1).optional(),
  rotatedAt: z.number().int().nonnegative().optional(),
})
const refInput = z.object({ id: z.string().min(1) })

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

const secretRef = (id: string): string => `DSH_CRED_${id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`

function entityOf(domain: PeopleDomain, id: string, row: CredentialRecord): WorkspaceEntity {
  return {
    id: EntityId(id), rev: revOf(domain, CREDENTIAL_KIND, id) + 1, name: row.name, provider: row.provider, usedBy: row.usedBy,
    rotatedAt: row.rotatedAt, by: row.by,
  }
}

function rowOf(domain: PeopleDomain, actor: WorkspaceActor, id: string): CredentialRecord | undefined {
  const row = domain.table('credential').get(id)
  return row?.spaceId === actor.spaceId ? row : undefined
}

function need(domain: PeopleDomain, actor: WorkspaceActor, id: string): CredentialRecord {
  const row = rowOf(domain, actor, id)
  if (row === undefined) throw invalid('credential.not-found', { id })
  return row
}

function resolveUsedBy(catalog: Catalog, provider: string, explicit: readonly string[] | undefined): string[] {
  if (explicit !== undefined) return [...new Set(explicit)]
  const lower = provider.toLowerCase()
  return catalog.rows()
    .filter(row => row.id.toLowerCase() === lower || row.id.toLowerCase() === `mcp:${lower}`)
    .map(row => row.id)
}

function registerCredentialActions(env: PeopleEnv, catalog: Catalog): Array<() => void> {
  const { ctx, domain } = env
  const workspace = ctx.workspaceDomain
  const target = (id: string, label: string) => ({ kind: CREDENTIAL_KIND, id: EntityId(id), label })
  const labelOf = (id: string): string => (catalog.rows().find(row => row.id === id)?.['name'] as string | undefined) ?? id
  return [
    workspace.registerAction('createCredential', {
      authority: 'routine', actionClass: 'workforce', input: createInput,
      plan(input, actor) {
        const wanted = input.name.toLowerCase()
        if ([...domain.table('credential').entries()].some(([, row]) => row.spaceId === actor.spaceId && row.name.toLowerCase() === wanted)) {
          throw invalid('credential.name-taken', { name: input.name })
        }
        for (const plugin of input.usedBy ?? []) {
          if (!catalog.rows().some(row => row.id === plugin)) throw invalid('plugin.not-found', { id: plugin })
        }
        const minted = { id: input.id ?? slug(input.name) }
        if (input.id === undefined) {
          for (let n = 2; domain.table('credential').get(minted.id) !== undefined; n++) minted.id = `${slug(input.name)}-${n}`
        } else if (domain.table('credential').get(minted.id) !== undefined) {
          throw invalid('credential.name-taken', { name: input.name })
        }
        const usedBy = resolveUsedBy(catalog, input.provider, input.usedBy)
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
            await domain.transaction((tx) => { tx.table('credential').put(minted.id, row) })
            await bump(domain, CREDENTIAL_KIND, minted.id)
            return { value: minted.id, patches: [putPatch(CREDENTIAL_KIND, entityOf(domain, minted.id, row))] }
          },
          inverse: () => ({ action: 'deleteCredential', input: { id: minted.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createInput>>),
    workspace.registerAction('rotateCredential', {
      authority: 'routine', actionClass: 'workforce', input: rotateInput,
      plan(input, actor) {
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
            await domain.transaction((tx) => { tx.table('credential').put(input.id, row) })
            await bump(domain, CREDENTIAL_KIND, input.id)
            return { value: input.id, patches: [putPatch(CREDENTIAL_KIND, entityOf(domain, input.id, row))] }
          },
          inverse: () => ({ action: 'rotateCredential', input: { id: input.id, rotatedAt: before.rotatedAt } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof rotateInput>>),
    workspace.registerAction('deleteCredential', {
      authority: 'sensitive', actionClass: 'workforce', input: refInput,
      plan(input, actor) {
        const before = need(domain, actor, input.id)
        const bindings: Binding[] = before.usedBy.map(plugin => ({ kind: 'plugin', id: EntityId(plugin), label: labelOf(plugin), why: 'credential' }))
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
            await domain.transaction((tx) => { tx.table('credential').delete(input.id) })
            const rev = await bump(domain, CREDENTIAL_KIND, input.id)
            return { value: input.id, patches: [dropPatch(CREDENTIAL_KIND, input.id, rev + 1), ...patches] }
          },
          inverse: () => ({
            action: 'createCredential',
            input: { id: input.id, name: before.name, provider: before.provider, usedBy: before.usedBy, rotatedAt: before.rotatedAt },
          }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof refInput>>),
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
    ctx.workspaceDomain.registerKind(
      CREDENTIAL_KIND,
      spaceTableKind(domain.table('credential'), (actor, id) => rowOf(domain, actor, id), (id, row) => entityOf(domain, id, row)),
    ),
    ...registerCredentialActions(env, catalog),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
