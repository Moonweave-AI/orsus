/**
 * Web e2e: the Files tab of a Session whose Agent is bound to a resident's Docker environment lists that
 * environment's `/workspace`, not the Host workspace. It needs a Docker Engine and `DSH_ENV_IMAGE`, a digest-pinned
 * image with the helper at `/opt/cantilune/helper`; it skips otherwise. Every Engine object the test creates carries
 * the `cantilune.prefix=<prefix>` label and is removed before the test ends.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser } from 'playwright'
import { expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-agent-preset-registry'
import type {} from '@moonweaveai/dsh-session-projection'
import type * as EnvironmentModule from '@moonweaveai/dsh-experimental-environment'
import type * as DockerModule from '@moonweaveai/dsh-experimental-environment-docker'
import type * as RemoteHelperModule from '@moonweaveai/dsh-remote-helper'
import { systemClock } from '@moonweaveai/dsh-util-time'
import { launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'
import { connectFreshWorkspace, saveFailureShot } from './support.ts'

const IMAGE = process.env['DSH_ENV_IMAGE']
const DOCKER_HOST = process.env['DOCKER_HOST']
const SOCKET = process.env['DSH_ENV_DOCKER_SOCKET']
  ?? (DOCKER_HOST?.startsWith('unix://') === true ? DOCKER_HOST.slice('unix://'.length) : '/var/run/docker.sock')
/** Host directory for the helper sockets of a Linux Engine (`dataStreams: sockets`); a VM-backed Engine mounts none. */
const SOCKET_PARENT = process.env['DSH_ENV_E2E_ROOT'] ?? homedir()
const FIXTURE = new URL('../../../snapshots/web/lifecycle-chrome/session.v3.jsonl', import.meta.url).pathname
const OVERLAY = new URL('./environment-files.overlay.yml', import.meta.url).pathname
const INSTALL_ANCHORS = [new URL('../../../packages/experimental/client-ui-session-workbench/package.json', import.meta.url).pathname]
const PROMPT = 'Reply with the single word LIGHTHOUSE and stop.'
const NOTE = 'resident-environment-note.txt'

/** Import the built package so the plugins share the Host's module copies. */
async function built<T>(group: string, name: string): Promise<T> {
  return await import(new URL(`../../../packages/${group}/${name}/lib/index.js`, import.meta.url).href) as T
}

it.skipIf(webSnapshotMode() === 'record' || IMAGE === undefined)('Files lists /workspace of a resident\'s environment', async () => {
  const prefix = `dshweb-${Math.random().toString(36).slice(2, 10)}`
  const socketRoot = await mkdtemp(join(SOCKET_PARENT, 'dsh-web-e2e-'))
  const scaffold = await launchWebScaffold({
    extraOverlayPath: OVERLAY, extraInstallAnchors: INSTALL_ANCHORS, replayFixture: FIXTURE, paceMs: 5, compareReplaySession: false,
  })
  const ctx: Context = scaffold.ctx
  let browser: Browser | undefined
  let engine: InstanceType<typeof DockerModule.EngineClient> | undefined
  let failed = false
  let shot: (() => Promise<void>) | undefined
  try {
    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: 'en-US' })
    const consoleErrors = watchConsole(page)
    shot = async () => { await saveFailureShot(page, `environment-files-${process.pid}`) }
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
    const settled = scaffold.whenTurnSettled()
    const input = page.locator('[data-composer-input]').first()
    await input.fill(PROMPT)
    await input.press('Enter')
    const sessionId = await settled
    // The services mount after the first turn so the replayed boot is the shipped one.
    const environment = await built<typeof EnvironmentModule>('experimental', 'environment')
    const docker = await built<typeof DockerModule>('experimental', 'environment-docker')
    const helper = await built<typeof RemoteHelperModule>('ssh', 'remote-helper')
    engine = new docker.EngineClient({ socketPath: SOCKET, apiVersion: '1.41', requestTimeoutMs: 30_000 })
    if (ctx.get('remoteHelper') === undefined) await ctx.plugin(helper.RemoteHelperService)
    const plugin = environment.createEnvironmentPlugin({ clock: systemClock, hostWorkspacePath: () => scaffold.workspaceCwd })
    await ctx.plugin(plugin, environment.Config({
      providers: ['docker'], defaultEgressPosture: 'disabled', defaultImage: environment.ImageRef(IMAGE as string), defaultMemoryMiB: 512, defaultCpus: 1,
    }))
    await ctx.plugin(docker.createEnvironmentDockerPlugin({}), docker.Config({ socketPath: SOCKET, socketRoot, namePrefix: prefix }))
    await ctx.plugin(environment.EnvironmentBindings, environment.EnvironmentBindingConfig({ mode: 'none' }))

    const agent = ctx.agents.get(sessionId)
    if (agent === undefined) throw new Error('settled Session has no live Agent')
    await writeFile(join(scaffold.workspaceCwd, 'host-only-file.txt'), 'host')

    const binding = await ctx.environmentBindings.bind(agent, { mode: 'own', request: { volumes: [{ name: 'workspace', mountPath: '/workspace', readOnly: false }] } }, { source: 'charter', residentId: 'web-e2e-resident' })
    expect(binding.mounted).toBe(true)
    const container = `${prefix}-${binding.data.environmentId}`
    const written = await engine.exec(container, ['sh', '-c', `printf environment > /workspace/${NOTE}`])
    expect(written, JSON.stringify(written)).toMatchObject({ exitCode: 0 })

    await page.getByText('LIGHTHOUSE', { exact: true }).waitFor()
    const column = page.locator('[data-rightbar-col]')
    await page.locator('[data-sidebar-right-toggle]').click()
    await column.locator('[data-workbench-launcher="files"]').click()
    await column.locator('[data-workbench-files]').waitFor({ state: 'visible' })
    await expect.poll(() => column.locator('[data-workbench-files-root]').getAttribute('data-workbench-files-root')).toBe('environment')
    expect(await column.locator('[data-workbench-files-root]').innerText()).toContain('/workspace')
    const files = column.locator('[data-workbench-files]')
    await files.getByText(NOTE, { exact: true }).waitFor({ state: 'visible' })
    expect(await files.getByText('host-only-file.txt', { exact: true }).count()).toBe(0)
    expect(consoleErrors.pageErrors).toEqual([])
  } catch (error: unknown) {
    failed = true
    await shot?.()
    throw error
  } finally {
    await browser?.close()
    for (const record of ctx.get('environments')?.list({ provider: 'docker' }) ?? []) {
      await ctx.environments.destroy(record.id, { kind: 'system', id: 'web-e2e' }, { keepVolumes: false }).catch(() => {})
    }
    // A failed scenario consumed fewer model calls than recorded; its own error is the one to report.
    await scaffold.close().catch((error: unknown) => { if (!failed) throw error })
    if (engine !== undefined) {
      const left = await engine.listOwned(prefix)
      for (const name of left.containers) await engine.removeContainer(name)
      for (const name of left.networks) await engine.removeNetwork(name)
      for (const name of left.volumes) await engine.removeVolume(name)
    }
    await rm(socketRoot, { recursive: true, force: true })
  }
}, 240_000)
