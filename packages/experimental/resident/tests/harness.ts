/** Test composition: the real storage hub, domain facility, and JSON backend around the resident plugin. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/cantilune-storage-json'
import * as residentPlugin from '../src/index.ts'
import { acceptAllResolver } from './charter-fixtures.ts'
import type { ApprovalRef, CharterDraft, ProvisionRequest, ResidentId } from '../src/index.ts'
import { DutyId } from '../src/index.ts'

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

/**
 * Create a fresh storage root that is removed after the test.
 * @returns absolute directory path.
 */
export async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-resident-'))
  roots.push(root)
  return root
}

/** Everything a test can reach after `boot`. */
export interface Booted {
  readonly ctx: Context
  readonly facility: DomainFacility
  readonly warn: ReturnType<typeof vi.fn>
}

/**
 * Compose storage over `root` without the resident plugin.
 * @param root - directory the JSON backend stores units in.
 * @returns the context and facility.
 */
export async function bootStorage(root: string): Promise<Booted> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  const backend = new JsonStorageBackend(root)
  ctx.storage.backend.register('json', backend)
  const facility = new DomainFacility(ctx, { backend: 'json' })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  ctx.effect(() => () => backend.close(), 'test.backendClose')
  return { ctx, facility, warn }
}

/**
 * Compose storage over `root` and load the resident plugin with `config`. The
 * resident registry resolves every charter reference and accepts every approval.
 * @param root - directory the JSON backend stores units in.
 * @param config - plugin config; resolved through the plugin's schema.
 * @returns the context, facility, and warning spy.
 */
export async function boot(root: string, config: Partial<residentPlugin.Config> = {}): Promise<Booted> {
  const booted = await bootStorage(root)
  await booted.ctx.plugin(residentPlugin, residentPlugin.Config(config))
  booted.ctx.residents.registerCharterResolver(acceptAllResolver)
  return booted
}

/**
 * Rewrite a stored resident as `probation`, a state that only rows upgraded under a pending denial keep.
 * @param booted - Host whose open resident domain holds the record.
 * @param id - resident to rewrite.
 * @returns after the row is durable.
 */
export async function retainProbation(booted: Booted, id: ResidentId): Promise<void> {
  const table = booted.facility.get('resident')?.table('residents')
  const record = table?.get(id)
  if (table === undefined || typeof record !== 'object' || record === null) throw new Error(`no stored resident '${id}'`)
  await table.put(id, { ...record, state: 'probation' })
}

/** A human approval for tests. */
export const approval: ApprovalRef = {
  kind: 'human',
  principal: 'principal-owner',
  at: new Date('2026-11-08T08:00:00.000Z'),
  requestId: 'request-1',
}

/**
 * Build a valid charter draft.
 * @param overrides - fields to replace.
 * @returns the draft.
 */
export function charterDraft(overrides: Partial<CharterDraft> = {}): CharterDraft {
  return {
    role: { title: 'Research analyst' },
    purpose: 'Keep the team informed about its field.',
    domains: [{ kind: 'space-page', id: 'page-research' }],
    accountabilities: ['Summarize new papers weekly'],
    duties: [{
      id: DutyId('duty-weekly'),
      kind: 'routine',
      triggers: [{ kind: 'schedule', config: { cron: '0 9 * * 1' } }],
      procedure: 'Write the weekly digest.',
      output: 'report-page',
      autonomy: 1,
      topicKey: { template: 'digest:{week}' },
      cooldownMs: 0,
      maxActivationsPerDay: 1,
    }],
    autonomy: {
      'read': 3, 'write-domain': 2, 'task': 2, 'message-agent': 2, 'message-human': 1,
      'external-send': 1, 'merge-deploy': 0, 'spend': 0, 'workforce': 0,
    },
    budget: { dailyTokenLimit: 100_000 },
    scopes: [{ scope: { kind: 'space-page', id: 'page-research' }, access: 'write' }],
    escalation: [{ kind: 'human', principal: 'principal-owner' }],
    quietHours: [{ cron: '0 22 * * *', durationMinutes: 480, timeZone: 'UTC' }],
    presetId: 'default',
    personaPage: { spaceId: 'space-1', pageId: 'persona-1' },
    kpis: [{ metric: 'digests-published', target: 4 }],
    ...overrides,
  }
}

/**
 * Build a provision request.
 * @param name - display name.
 * @param overrides - request fields to replace.
 * @returns the request.
 */
export function provisionRequest(name = 'Ada', overrides: Partial<ProvisionRequest> = {}): ProvisionRequest {
  return { name, charter: charterDraft(), ...overrides }
}
