/** What a saved profile reports about a connection: the step being taken, and why a host serves files only. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { expect, it, onTestFinished, vi } from 'vitest'
import { SshEnvironmentProvider, SshProfileStore, SshProfilesService, sshImageRef, type SshHelperLink } from '../src/index.ts'
import { createFakeLinks } from './support.ts'

it('reports the step while a host connects, then the limit until the host is released', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ssh-setup-state-'))
  const ctx = new Context()
  const opened = Promise.withResolvers<SshHelperLink>()
  const fake = createFakeLinks()
  const provider = new SshEnvironmentProvider({
    aliases: new Map(),
    links: fake.factory,
    profileLinks: {
      openProfile: (_profile, _secret, _signal, onProgress) => {
        onProgress?.({ stage: 'send', percent: 30 })
        return opened.promise
      },
    },
  })
  const profiles = new SshProfilesService(ctx, { store: new SshProfileStore({ jsonPath: join(dir, 'profiles.json') }), provider })
  onTestFinished(async () => {
    await provider.dispose()
    await ctx.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  await profiles.upsertProfile({ alias: 'alpine', host: 'alpine.internal', username: 'dev' })
  const created = await provider.create({
    provider: 'ssh', isolation: 'remote', image: sshImageRef('alpine'),
    resources: { cpus: 1, memoryMiB: 512, gpus: 0 }, network: { posture: 'balanced' }, volumes: [],
    idleSuspendMinutes: 30, destroyAfterDays: 7, guiIdleStopMinutes: 15,
  }, EnvironmentId('env-alpine'))
  const starting = provider.start(created.instanceId)
  await vi.waitFor(async () => {
    expect((await profiles.listProfiles())[0]).toMatchObject({ setup: { stage: 'send', percent: 30 } })
  })
  const connected = await fake.factory.open('alpine', {} as never)
  opened.resolve({ connection: connected.connection, limit: { reason: 'musl' }, dispose: () => connected.dispose() })
  await starting
  const [view] = await profiles.listProfiles()
  expect(view?.setup).toBeUndefined()
  expect(view?.limit).toEqual({ reason: 'musl' })
  await provider.stop(created.instanceId)
  expect((await profiles.listProfiles())[0]?.limit).toBeUndefined()
})
