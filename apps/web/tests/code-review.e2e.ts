/**
 * Browser flow of the Code review page on the organization profile, over a local branch of a real Git repository: open the
 * review from the More view's page, read its changes, comment on a line, merge, and use the page on a phone width.
 */
import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { ORGANIZATION_PROFILE } from './customize-support.ts'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

const run = promisify(execFile)

async function repository(cwd: string): Promise<void> {
  const git = async (...args: string[]) => {
    await run('git', ['-c', 'user.name=Atlas', '-c', 'user.email=atlas@example.test', ...args], { cwd })
  }
  await git('init', '--initial-branch=main')
  await writeFile(join(cwd, 'session.ts'), 'export const retries = 1\n')
  await git('add', 'session.ts')
  await git('commit', '-m', 'Add session settings')
  await git('checkout', '-b', 'fix-login-timeout')
  await writeFile(join(cwd, 'session.ts'), 'export const retries = 3\n')
  await git('commit', '-am', 'Retry the login request')
  await git('checkout', 'main')
}

it('reads, comments on, and merges a local branch, and works at phone width', async () => {
  const host = await launchWebScaffold(ORGANIZATION_PROFILE)
  try {
    const { space } = await host.ctx.spaceRegistry.ensureCleanPersonalSpace('Test owner')
    await repository(host.workspaceCwd)
    const workspace = await host.ctx.workspaceRegistry.create(host.workspaceCwd)
    await host.ctx.spaceRegistry.setMount(space.id, workspace.id)
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.setViewportSize({ width: 1440, height: 900 })
      const tripwire = watchConsole(page)
      await page.goto(host.authenticatedUrl, { waitUntil: 'load' })
      page.setDefaultTimeout(15_000)
      await page.getByRole('button', { name: 'More', exact: true }).click()
      await page.getByRole('button', { name: /^Code review/ }).click()

      const review = page.getByRole('region', { name: 'Code review', exact: true })
      await review.getByRole('button', { name: /Retry the login request/ }).click()
      await review.getByRole('heading', { name: 'Retry the login request', level: 2 }).waitFor()
      expect(new URL(page.url()).hash).toContain('#/review/local/')

      await review.getByRole('tab', { name: 'Changes' }).click()
      const file = review.getByRole('region', { name: 'session.ts', exact: true })
      await file.getByText('export const retries = 3').waitFor()
      // The list stays beside the changes at this width.
      expect(await review.getByRole('button', { name: /Retry the login request/ }).isVisible()).toBe(true)
      await file.getByRole('button', { name: 'Comment on line 1', exact: true }).click({ force: true })
      await review.getByRole('textbox', { name: 'Write a comment' }).fill('Three tries are enough.')
      await review.getByRole('button', { name: 'Add comment' }).click()
      await review.getByText('Three tries are enough.').waitFor()

      await page.setViewportSize({ width: 390, height: 844 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
      await review.getByRole('button', { name: 'Back to the list' }).click()
      await review.getByRole('button', { name: /Retry the login request/ }).click()
      await review.getByRole('button', { name: 'Merge', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Merge commit' }).click()
      await page.getByRole('dialog').getByRole('button', { name: 'Merge', exact: true }).click()
      await expect.poll(async () => (await run('git', ['log', '--oneline', 'main'], { cwd: host.workspaceCwd })).stdout)
        .toContain('Retry the login request')
      expect(tripwire.pageErrors).toEqual([])
      expect(tripwire.warnings).toEqual([])
    } finally {
      await browser.close()
    }
  } finally {
    await host.close()
  }
})
