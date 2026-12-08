/** Real Engine regressions for newly created and retained root-owned Chromium profile volumes. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EnvironmentId, ImageRef, type EnvironmentSpec } from '@moonweaveai/orsus-experimental-environment'
import { DockerEnvironmentProvider, EngineClient, type DockerSpec } from '../src/index.ts'
import { volumeNameOf } from '../src/containers.ts'
import { volumeOwnershipContainerBody } from '../src/volume-ownership.ts'
import { dockerSpec, specFor } from './support/fixtures.ts'
import { discoverTargets, E2E_IMAGE, rawGet } from './support/runtime.ts'

const targets = await discoverTargets()

for (const target of targets) {
  describe.skipIf(!target.ready)(`managed volume ownership on ${target.kind}`, () => {
    let root: string
    let engine: EngineClient
    let provider: DockerEnvironmentProvider
    let docker: DockerSpec
    let spec: EnvironmentSpec
    let name: string
    const id = EnvironmentId('volume-ownership')

    beforeEach(async () => {
      root = await mkdtemp('/tmp/orsus-volume-owner-')
      docker = dockerSpec(target.socketPath!, root, {
        namePrefix: `ownership-${randomUUID().slice(0, 8)}`, dataStreams: 'admin-only',
        pull: 'never', requestTimeoutMs: 30_000,
      })
      engine = new EngineClient(docker)
      provider = new DockerEnvironmentProvider({ spec: docker, engine })
      spec = specFor({ image: ImageRef(E2E_IMAGE!), volumes: [
        { name: 'workspace', mountPath: '/workspace', readOnly: false },
        { name: 'chromium-profile', mountPath: '/workspace/.chromium-profile', readOnly: false, scope: 'owner' },
        { name: 'reference', mountPath: '/reference', readOnly: true },
      ] })
      name = (await provider.create(spec, id)).instanceId
    })

    afterEach(async () => {
      await provider.dispose()
      const objects = await engine.listOwned(docker.namePrefix)
      for (const container of objects.containers) await engine.removeContainer(container)
      for (const network of objects.networks) await engine.removeNetwork(network)
      for (const volume of objects.volumes) await engine.removeVolume(volume)
      await rm(root, { recursive: true, force: true })
    })

    async function guest(script: string): Promise<{ exitCode: number; stdout: string }> {
      return engine.exec(name, ['sh', '-c', script])
    }

    it('makes the fresh nested profile writable without granting privileges or changing read-only volumes', async () => {
      await engine.startContainer(name)
      expect((await guest('stat -c "%u:%g %a" /workspace/.chromium-profile')).stdout.trim()).toBe('0:0 755')
      expect((await guest('test -w /workspace/.chromium-profile')).exitCode).not.toBe(0)
      await provider.start(name)
      expect((await guest('stat -c "%u:%g %a" /workspace/.chromium-profile')).stdout.trim()).toBe('1000:1000 755')
      expect((await guest('printf retained > /workspace/.chromium-profile/Cookies')).exitCode).toBe(0)
      expect((await guest('stat -c "%u:%g %a" /reference')).stdout.trim()).toBe('0:0 755')
      expect((await guest('test -w /reference')).exitCode).not.toBe(0)
      expect((await guest('id -u; sed -n "/^CapEff:/p" /proc/self/status')).stdout).toMatch(/^1000\nCapEff:\s+0+\n$/u)
      expect(await rawGet(target.socketPath!, `/containers/${name}/json`)).toMatchObject({
        Config: { User: '1000:1000' }, HostConfig: { ReadonlyRootfs: true, CapDrop: ['ALL'], Privileged: false },
      })
    })

    it('repairs a retained broken profile on Host adoption while preserving its data and file modes', async () => {
      await provider.start(name)
      expect((await guest('printf retained > /workspace/.chromium-profile/Cookies; chmod 640 /workspace/.chromium-profile/Cookies')).exitCode).toBe(0)
      await provider.stop(name)
      const profile = spec.volumes.find(volume => volume.name === 'chromium-profile')!
      const helper = `${name}-seed-broken-owner`
      await engine.createContainer(helper, volumeOwnershipContainerBody({
        image: spec.image, docker, id, resources: spec.resources, user: '0:0',
        volumes: [volumeNameOf(docker.namePrefix, id, profile)],
      }), docker.platform)
      try {
        await engine.startContainer(helper)
        expect(await engine.waitContainer(helper)).toBe(0)
      } finally {
        await engine.removeContainer(helper)
      }
      await engine.startContainer(name)
      expect((await guest('test -w /workspace/.chromium-profile')).exitCode).not.toBe(0)
      await provider.dispose()
      provider = new DockerEnvironmentProvider({ spec: docker, engine })
      provider.hydrate(name, id, spec, true)
      await provider.start(name)
      expect((await guest('cat /workspace/.chromium-profile/Cookies; stat -c " %u:%g %a" /workspace/.chromium-profile/Cookies')).stdout.trim())
        .toBe('retained 1000:1000 640')
      expect((await guest('test -w /workspace/.chromium-profile')).exitCode).toBe(0)
      expect((await engine.listOwned(docker.namePrefix)).containers).toEqual([name])
    })
  })
}
