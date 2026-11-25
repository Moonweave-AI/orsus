/** Browser navigation helpers for the product's English Space member sign-in. */
import type { Locator, Page } from 'playwright'
import { spacePeerBindRoute } from '../../../packages/experimental/space-peer-auth/src/protocol.ts'

/**
 * Select the named Space and open its Members page.
 * @param page - loaded Web browser.
 * @param title - Space title in the switcher.
 */
export async function openSpaceMembers(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: 'Switch Space', exact: true }).click()
  await page.getByRole('menuitem', { name: title, exact: true }).click()
  const sidebar = page.getByRole('navigation', { name: 'Workspace navigation', exact: true })
  const tree = sidebar.getByRole('button', { name: title, exact: true })
  await tree.waitFor()
  if (await tree.getAttribute('aria-expanded') !== 'true') await tree.click()
  await sidebar.getByRole('button', { name: 'Page menu', exact: true }).first().click()
  await page.getByRole('menuitem', { name: 'Members', exact: true }).click()
}

/**
 * Open the credential form from the selected Space's Members page.
 * @param page - loaded Web browser.
 * @param title - Space title shown in the form.
 * @returns the opened credential form.
 */
export async function openSpaceMemberSignIn(page: Page, title: string): Promise<Locator> {
  await openSpaceMembers(page, title)
  await page.getByRole('button', { name: /^(Sign in|Switch member)$/u }).click()
  const form = page.getByRole('dialog', { name: `Sign in to ${title}`, exact: true })
  await form.waitFor()
  return form
}

/**
 * Submit a member password and wait for the form to close on success.
 * @param page - loaded Web browser.
 * @param input - Space and credentials. Scoped compositions also require a successful peer exchange.
 */
export async function signInSpaceMember(page: Page, input: {
  readonly space: string
  readonly name: string
  readonly password: string
  readonly bindPeer?: boolean
}): Promise<void> {
  const form = await openSpaceMemberSignIn(page, input.space)
  await form.getByRole('textbox', { name: 'Email or member name', exact: true }).fill(input.name)
  await form.getByLabel('Password', { exact: true }).fill(input.password)
  const submit = form.getByRole('button', { name: 'Sign in', exact: true })
  if (input.bindPeer === true) {
    await Promise.all([
      page.waitForResponse(response => response.ok() && new URL(response.url()).pathname === spacePeerBindRoute),
      submit.click(),
    ])
  } else {
    await submit.click()
  }
  await form.waitFor({ state: 'detached' })
}
