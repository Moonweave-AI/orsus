/** Git Worktrees opt-in through the shipped plugin manager, profile, and Loader. */

import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { FiberState } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-worktree'
import { chromium } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import { ensurePersonalSpace, openCustomize, ORGANIZATION_PROFILE } from './customize-support.ts'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, PLUGIN_TOGGLE_SETTLE_MS, saveFailureShot } from './support.ts'

const BUNDLE = '@moonweaveai/orsus-experimental-tool-worktree'
const exec = promisify(execFile)

it('persists the Git Worktrees switch and removes its capability while retaining checkouts', async () => {
  const scaffold = await launchWebScaffold(ORGANIZATION_PROFILE)
  await ensurePersonalSpace(scaffold)
  const browserPromise = chromium.launch()
  onTestFinished(async () => {
    try {
      await (await browserPromise).close()
    } finally {
      await scaffold.close()
    }
  })
  const browser = await browserPromise
  const page = await newEnglishPage(browser)
  const tripwire = watchConsole(page)
  onTestFailed(() => saveFailureShot(page, 'web-e2e-worktree-opt-in'))
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  await connectFreshWorkspace(page, scaffold.workspaceCwd)
  const agent = scaffold.ctx.agents.list()[0]
  if (agent === undefined) throw new Error('connected workspace did not create an Agent')
  const repository = agent.session.header.cwd
  if (repository === undefined) throw new Error('connected workspace has no directory')
  const git = (...args: string[]) => exec('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: repository,
    env: {
      ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '', GIT_CONFIG_PARAMETERS: '', GIT_CONFIG_COUNT: '0',
      GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined,
    },
  })
  await git('init', '-b', 'main')
  await git('config', 'core.autocrlf', 'false')
  await writeFile(join(repository, 'retained.txt'), 'retained checkout\n')
  await git('add', 'retained.txt')
  await git('-c', 'user.name=Worktree fixture', '-c', 'user.email=worktree@example.invalid', '-c', 'commit.gpgSign=false',
    'commit', '-m', 'initial')

  const tools = () => scaffold.ctx.tools.schemas(agent).map(schema => schema.name)
  // The organization profile keeps the Worktree service active itself; the bundle adds the agent's tools.
  const rows = () => [...scaffold.ctx.loader.entries()]
    .filter(entry => ['worktree', 'tool-worktree'].includes(entry.options.id) && entry.fiber?.state === FiberState.ACTIVE)
    .map(entry => entry.options.id).sort()
  const selectedBundles = async (): Promise<string[]> => {
    const manifest = JSON.parse(await readFile(join(scaffold.harnessHome, 'profiles/scaffold/package.json'), 'utf8')) as {
      orsus?: { profile: { bundles: string[] } }
    }
    return manifest.orsus!.profile.bundles
  }
  const worktreeSwitch = async () => (await openCustomize(page)).getByRole('switch', { name: 'Enable Git Worktrees', exact: true })
  let toggle = await worktreeSwitch()
  expect(await toggle.getAttribute('aria-checked')).toBe('false')
  expect(await selectedBundles()).not.toContain(BUNDLE)
  expect(rows()).toEqual(['worktree'])
  expect(tools()).toContain('working_directory')
  expect(tools()).not.toContain('create_worktree')

  await toggle.click()
  await expect.poll(() => rows(), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toEqual(['tool-worktree', 'worktree'])
  await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('true')
  expect(await selectedBundles()).toContain(BUNDLE)
  expect(tools()).toContain('create_worktree')
  const created = await scaffold.ctx.worktrees.create(agent, { name: 'gui-opt-in' })
  expect(await readFile(join(created.path, 'retained.txt'), 'utf8')).toBe('retained checkout\n')
  expect(scaffold.ctx.workingDirectory.get(agent.session)).toBe(created.path)

  await page.reload({ waitUntil: 'load' })
  toggle = await worktreeSwitch()
  await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('true')
  expect(tools()).toContain('create_worktree')
  await toggle.click()
  await expect.poll(() => rows(), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toEqual(['worktree'])
  await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('false')
  expect(await selectedBundles()).not.toContain(BUNDLE)
  expect(tools()).not.toContain('create_worktree')
  expect(tools()).toContain('working_directory')
  expect(await readFile(join(created.path, 'retained.txt'), 'utf8')).toBe('retained checkout\n')
  expect((await git('show-ref', '--verify', 'refs/heads/gui-opt-in')).stdout).toContain(created.baseCommit)
  expect(scaffold.ctx.workingDirectory.get(agent.session)).toBe(created.path)

  await page.reload({ waitUntil: 'load' })
  toggle = await worktreeSwitch()
  await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false')
  expect(tools()).not.toContain('create_worktree')
  expect(await selectedBundles()).not.toContain(BUNDLE)
  expect(tripwire.pageErrors).toEqual([])
})
