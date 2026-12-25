// Web e2e scenario: the plugin lifecycle on the organization profile's Customize page, with real pnpm on local fixture
// packages and the live profile's HMR. The page enables, disables, and uninstalls; Customize has no install of a local
// package with live progress, so installs and upgrades go through the manager methods behind the agent's plugin_manager
// tool. Every step checks which plugin version runs through the trace its apply and disposal append.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ChangeResult } from '@moonweaveai/orsus-plugin-manager'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { ensurePersonalSpace, openCustomize, openPlugin, ORGANIZATION_PROFILE } from './customize-support.ts'
import { ZH_BROWSER_LOCALE } from './support.ts'

const NAME = 'e2e-hmr-addon'

/** Real pnpm with its store, cache, and metadata under a test directory and no registry access. */
function isolatedPnpm(scratch: string) {
  return {
    command: 'pnpm', args: [],
    // pnpm 11 reads settings from pnpm_config_* variables.
    env: { pnpm_config_store_dir: join(scratch, 'pnpm-store'), pnpm_config_cache_dir: join(scratch, 'pnpm-cache'), pnpm_config_offline: 'true' },
  }
}

describe('web e2e: plugin lifecycle with HMR', () => {
  let scratch: string
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  let tracePath: string

  /** Write one version of the fixture bundle, whose only row is its own plugin, into a directory of its own. */
  async function version(label: string, body = ''): Promise<string> {
    const dir = join(scratch, 'sources', label)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: NAME, version: `${label.replace(/\D/gu, '') || '0'}.0.0`, type: 'module', main: './index.mjs',
      orsus: { bundle: { patch: './cordis.patch.yml' } },
    }))
    await writeFile(join(dir, 'cordis.patch.yml'), `- insert:\n    - id: ${NAME}\n      name: ${NAME}\n`)
    await writeFile(join(dir, 'index.mjs'), `${body}
import { appendFileSync } from 'node:fs'
export const name = '${NAME}'
export function apply(ctx) {
  appendFileSync(${JSON.stringify(tracePath)}, 'start:${label}\\n')
  ctx.effect(() => () => { appendFileSync(${JSON.stringify(tracePath)}, 'stop:${label}\\n') })
}
`)
    return dir
  }

  /** The trace lines since the last call, after the given ones have arrived. */
  async function traced(expected: string[]): Promise<void> {
    await expect.poll(async () => (await readFile(tracePath, 'utf8')).split('\n').filter(Boolean), { timeout: 10_000 }).toEqual(expected)
    await writeFile(tracePath, '')
  }

  /** The running profile's manager, whose methods the agent's plugin_manager tool calls. */
  function manager() {
    return scaffold.ctx.get('pluginManager')!
  }

  /** Upgrade as the agent's tool does: an installed package is removed before another version is installed. */
  async function reinstall(spec: string): Promise<ChangeResult> {
    const removed = await manager().removeBundle(NAME)
    expect(removed.application, JSON.stringify(removed)).not.toBe('failed')
    return manager().installBundle(spec)
  }

  /** Install a spec through the Host and switch the bundle on from its Customize card. */
  async function installAndEnable(spec: string): Promise<Locator> {
    const installed = await manager().installBundle(spec, { enabled: false })
    expect(installed.application, JSON.stringify(installed)).not.toBe('failed')
    const customize = await openCustomize(page)
    await customize.getByRole('switch', { name: `启用 ${NAME}`, exact: true }).click({ timeout: 30_000 })
    return customize
  }

  async function uninstallThroughPage(): Promise<void> {
    const detail = await openPlugin(page, NAME)
    await detail.getByRole('button', { name: '卸载', exact: true }).click()
    await page.getByRole('dialog', { name: `移除 ${NAME}？` }).getByRole('button', { name: '移除', exact: true }).click()
    const customize = await openCustomize(page)
    await expect.poll(() => customize.getByRole('switch', { name: `启用 ${NAME}`, exact: true }).count(), { timeout: 30_000 }).toBe(0)
  }

  async function dependency(): Promise<string | undefined> {
    const manifest = JSON.parse(await readFile(join(scaffold.harnessHome, 'profiles', 'scaffold', 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
    }
    return manifest.dependencies?.[NAME]
  }

  beforeAll(async () => {
    scratch = await mkdtemp(join(tmpdir(), 'orsus-plugin-hmr-'))
    tracePath = join(scratch, 'trace.log')
    await writeFile(tracePath, '')
    scaffold = await launchWebScaffold({ ...ORGANIZATION_PROFILE, profile: { packages: [], packageManager: isolatedPnpm(scratch) } })
    await ensurePersonalSpace(scaffold)
    browser = await chromium.launch()
    page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl)
    await page.waitForSelector('[class*="frame"]')
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    await rm(scratch, { recursive: true, force: true })
  })

  it('installs, switches off and on, and upgrades without a restart', async () => {
    const v1 = await version('v1')
    const panel = await installAndEnable(`file:${v1}`)
    await traced(['start:v1'])
    const toggle = panel.getByRole('switch', { name: `启用 ${NAME}`, exact: true })
    await toggle.click()
    await traced(['stop:v1'])
    await toggle.click()
    await traced(['start:v1'])
    // Installing over the installed package is refused; the upgrade removes it first.
    const v2 = await version('v2')
    expect(await manager().installBundle(`file:${v2}`)).toMatchObject({ application: 'failed', error: { code: 'already-installed' } })
    const upgraded = await reinstall(`file:${v2}`)
    expect(upgraded, JSON.stringify(upgraded)).toMatchObject({ application: 'applied' })
    await traced(['stop:v1', 'start:v2'])
    // The page reads the upgrade from the Host's change announcement.
    const detail = await openPlugin(page, NAME)
    await detail.getByText('2.0.0', { exact: true }).first().waitFor({ timeout: 10_000 })
  }, 90_000)

  it('stops the running version and names the load error when the upgrade cannot load, then applies the fix', async () => {
    const broken = await version('v3', "import 'e2e-hmr-missing-dependency'\n")
    const failed = await reinstall(`file:${broken}`)
    expect(failed).toMatchObject({ application: 'failed', error: { code: 'operation-error' } })
    expect(failed.error?.diagnostic).toContain('e2e-hmr-missing-dependency')
    await traced(['stop:v2'])
    // Switching the broken plugin off and on again loads the same files, and the Host names the missing dependency.
    const panel = await openCustomize(page)
    const toggle = panel.getByRole('switch', { name: `启用 ${NAME}`, exact: true })
    await toggle.click()
    await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false')
    await toggle.click()
    // Customize shows only the refusal code, so the diagnostic is read from the same switch on the Host.
    await manager().setBundleEnabled(NAME, false)
    expect((await manager().setBundleEnabled(NAME, true)).error?.diagnostic).toContain('e2e-hmr-missing-dependency')
    await traced([])
    const fixed = await version('v4')
    expect(await reinstall(`file:${fixed}`)).toMatchObject({ application: 'applied' })
    await traced(['start:v4'])
  }, 90_000)

  it('reports an upgrade that loads but cannot start, then recovers with a working version', async () => {
    const throwing = await version('v5')
    await writeFile(join(throwing, 'index.mjs'), `export const name = '${NAME}'\nexport function apply() { throw new Error('v5 cannot start') }\n`)
    const failed = await reinstall(`file:${throwing}`)
    expect(failed).toMatchObject({ application: 'failed', error: { code: 'operation-error' } })
    expect(failed.error?.diagnostic).toContain('v5 cannot start')
    await traced(['stop:v4'])
    const working = await version('v6')
    expect(await reinstall(`file:${working}`)).toMatchObject({ application: 'applied' })
    await traced(['start:v6'])
  }, 90_000)

  it('uninstalls and reinstalls the same package with its new code', async () => {
    await uninstallThroughPage()
    await traced(['stop:v6'])
    // pnpm removes the package after its plugins stop.
    await expect.poll(dependency, { timeout: 30_000 }).toBeUndefined()
    const v7 = await version('v7')
    await installAndEnable(`file:${v7}`)
    await traced(['start:v7'])
    await uninstallThroughPage()
    await traced(['stop:v7'])
    await expect.poll(dependency, { timeout: 30_000 }).toBeUndefined()
  }, 90_000)

  it('starts a plugin linked to another directory without a restart', async () => {
    // A bare local path links the package to its directory, as for a plugin under development.
    const first = await version('v8')
    await installAndEnable(first)
    await traced(['start:v8'])
    expect(await dependency()).toMatch(/^link:/u)
    const moved = await version('v9')
    expect(await reinstall(moved)).toMatchObject({ application: 'applied' })
    await traced(['stop:v8', 'start:v9'])
    expect(await page.getByRole('alert').filter({ hasText: '重启' }).count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  }, 90_000)
})

describe('web e2e: plugin installation without HMR', () => {
  it('asks for a restart after installing into a profile that applies changes at startup', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'orsus-plugin-startup-'))
    let scaffold: WebScaffold | undefined
    try {
      const dir = join(scratch, 'addon')
      await mkdir(dir)
      await writeFile(join(dir, 'package.json'), JSON.stringify({
        name: NAME, version: '1.0.0', type: 'module', main: './index.mjs', orsus: { bundle: { patch: './cordis.patch.yml' } },
      }))
      await writeFile(join(dir, 'cordis.patch.yml'), `- insert:\n    - id: ${NAME}\n      name: ${NAME}\n`)
      await writeFile(join(dir, 'index.mjs'), `export const name = '${NAME}'\nexport function apply() {}\n`)
      scaffold = await launchWebScaffold({ profile: { packages: [], hmr: false, packageManager: isolatedPnpm(scratch) } })
      // Customize words no restart notice, so the Host's answer is the check.
      const result = await scaffold.ctx.get('pluginManager')!.installBundle(`file:${dir}`)
      expect(result, JSON.stringify(result)).toMatchObject({ application: 'restart-required' })
    } finally {
      await scaffold?.close()
      await rm(scratch, { recursive: true, force: true })
    }
  }, 120_000)
})
