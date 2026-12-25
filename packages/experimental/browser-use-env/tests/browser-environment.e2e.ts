/**
 * Two Agents browse one fixture site inside one container Chromium with different cookies. Skips without a Docker
 * engine. Runs in a digest-pinned Chromium image by default; when `ORSUS_ENV_IMAGE` names an `env-gui` image it runs in
 * that image the way the Docker provider does (read-only root, tmpfs `/tmp`, writable `/workspace` volume, image-carried
 * policy). Uses labelled containers and volumes and removes everything it creates.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { SupervisedBrowserRegistry, type EnvironmentId, type EnvironmentBinding } from '@moonweaveai/orsus-experimental-environment'
import { Config, createBrowserEnvironmentPlugin, PROFILE_POLICY } from '../src/index.ts'
import { docker, dockerAvailable, dockerExecRuntime, dockerWriteFile, E2E_LABEL } from './support/docker-exec.ts'

const GUI_IMAGE = process.env.ORSUS_ENV_IMAGE
const IMAGE = GUI_IMAGE ?? 'zenika/alpine-chrome@sha256:01212524dac7a050b2abd4637f615d4c3ea4a2ccceca2ee0410d4806378abcf8'
const CHROMIUM = GUI_IMAGE === undefined ? 'chromium-browser' : 'chromium'
const FIXTURE = fileURLToPath(new URL('./support/fixture-server.mjs', import.meta.url))
const FIXTURE_PORT = 8765
const POLICY = '/etc/chromium/policies/managed/orsus-profile.json'
const run = randomUUID().slice(0, 8)
const containerName = `orsus-s2-1-${run}`
const volumeName = `${containerName}-workspace`

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

describe.skipIf(!dockerAvailable())('browser environment in a container', () => {
  let ctx: Context
  const agents = new Map<string, Agent>()
  const browsers: Browser[] = []

  const processes = (pattern: string): number => Number(docker('exec', containerName, 'sh', '-c', `ps -o args | grep -c '[${pattern[0]}]${pattern.slice(1)}' || true`).trim())
  const mainBrowserProcesses = (): number => Number(docker('exec', containerName, 'sh', '-c',
    "ps -o args | grep '[r]emote-debugging-port' | grep -vc -e '--type=' || true").trim())

  beforeAll(async () => {
    if (GUI_IMAGE === undefined) {
      docker('run', '-d', '--name', containerName, '--label', `${E2E_LABEL}=${run}`, '--shm-size=256m', '--entrypoint', 'sleep', IMAGE, 'infinity')
      // The policy is root-owned like the one of the env-gui image; the browser user cannot rewrite it.
      docker('exec', '-u', 'root', containerName, 'sh', '-c', 'mkdir -p /etc/chromium/policies/managed')
      dockerWriteFile(containerName, POLICY, `${JSON.stringify(PROFILE_POLICY)}\n`, 'root')
    } else {
      docker('volume', 'create', '--label', `${E2E_LABEL}=${run}`, volumeName)
      docker('run', '-d', '--name', containerName, '--label', `${E2E_LABEL}=${run}`, '--shm-size=256m', '--read-only',
        '--tmpfs', '/tmp', '--tmpfs', '/var/tmp', '--mount', `type=volume,source=${volumeName},target=/workspace`, IMAGE, 'sleep', 'infinity')
    }
    dockerWriteFile(containerName, '/tmp/fixture-server.mjs', readFileSync(FIXTURE, 'utf8'))
    docker('exec', '-d', containerName, 'node', '/tmp/fixture-server.mjs', String(FIXTURE_PORT))
    const runtime = dockerExecRuntime(containerName, argv => argv[0] === CHROMIUM ? ['pkill', '-TERM', '-f', 'remote-debugging-port'] : undefined)
    ctx = new Context()
    ctx.provide('agents', fakeOf<Context['agents']>({ get: (id: SessionId) => agents.get(id) }))
    const supervisedBrowsers = new SupervisedBrowserRegistry()
    ctx.provide('environments', fakeOf<Context['environments']>({
      registerSupervisedBrowser: (browser: Parameters<SupervisedBrowserRegistry['register']>[0]) => supervisedBrowsers.register(browser),
    }))
    ctx.provide('remoteHelper', fakeOf<Context['remoteHelper']>({}))
    ctx.provide('environmentBindings', fakeOf<Context['environmentBindings']>({
      current: () => fakeOf<EnvironmentBinding>({ data: { environmentId: brandString<EnvironmentId>('env-e2e'), isolation: 'container', workspacePath: '/tmp' } }),
    }))
    await ctx.plugin(createBrowserEnvironmentPlugin({
      worlds: () => Promise.resolve({ subprocess: runtime, workspace: GUI_IMAGE === undefined ? '/tmp' : '/workspace', close: () => Promise.resolve() }),
    }), Config({
      chromiumCommand: CHROMIUM, startTimeoutMs: 60_000,
      ...GUI_IMAGE === undefined ? { profileDir: '/home/chrome/.config/chromium' } : {},
    }))
  }, 180_000)

  afterAll(async () => {
    for (const browser of browsers) await browser.close().catch(() => {})
    await ctx.fiber.dispose()
    docker('rm', '-f', containerName)
    if (GUI_IMAGE !== undefined) docker('volume', 'rm', '-f', volumeName)
  }, 60_000)

  function agentOf(id: string): Agent {
    const agent = fakeOf<Agent>({ id: brandString<SessionId>(id), ctx: new Context() })
    agents.set(id, agent)
    return agent
  }

  it('shows two Agents the same site with their own cookies in one browser', async () => {
    const alice = agentOf('alice')
    const bob = agentOf('bob')
    const [a, b] = await Promise.all([ctx.browserEnvironment.open(alice), ctx.browserEnvironment.open(bob)])
    expect(mainBrowserProcesses()).toBe(0)
    const [browserA, browserB] = await Promise.all([chromium.connectOverCDP(a.endpoint), chromium.connectOverCDP(b.endpoint)])
    browsers.push(browserA, browserB)
    const site = `http://127.0.0.1:${FIXTURE_PORT}/`
    const visit = async (browser: Browser, who: string): Promise<string> => {
      const context = browser.contexts()[0] ?? await browser.newContext()
      await context.addCookies([{ name: 'who', value: who, url: site }])
      const page = await context.newPage()
      await page.goto(site)
      return await page.locator('#cookie').innerText()
    }
    const [seenA, seenB] = await Promise.all([visit(browserA, 'alice'), visit(browserB, 'bob')])
    expect(seenA).toBe('who=alice')
    expect(seenB).toBe('who=bob')
    expect(mainBrowserProcesses()).toBe(1)
    expect((await a.ready()).contextId).not.toBe((await b.ready()).contextId)
    expect(browserA.contexts().flatMap(context => context.pages()).length).toBe(1)
    expect(JSON.parse(docker('exec', containerName, 'cat', POLICY))).toEqual(PROFILE_POLICY)
  }, 120_000)

  it('applies the managed policy in Chromium and stops everything with the runtime', async () => {
    const alice = agents.get('alice') as Agent
    const endpoint = await ctx.browserEnvironment.open(alice)
    const browser = await chromium.connectOverCDP(endpoint.endpoint)
    browsers.push(browser)
    const context = browser.contexts()[0] ?? await browser.newContext()
    const page = await context.newPage()
    await page.goto('chrome://policy')
    await page.getByText('PasswordManagerEnabled').first().waitFor({ timeout: 20_000 })
    await page.getByText('AutofillCreditCardEnabled').first().waitFor({ timeout: 20_000 })
    await ctx.fiber.dispose()
    expect(mainBrowserProcesses()).toBe(0)
    expect(processes('node:net')).toBe(0)
  }, 120_000)
})
