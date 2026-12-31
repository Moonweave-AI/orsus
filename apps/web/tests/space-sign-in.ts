/** Browser navigation helpers for the product's English Space member sign-in. */
import type { Locator, Page } from 'playwright'
import { spacePeerBindRoute } from '../../../packages/experimental/space-peer-auth/src/protocol.ts'

/**
 * Select the named Space and open its Members page.
 * @param page - loaded Web browser.
 * @param title - Space title in the switcher.
 */
export async function openSpaceMembers(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: /^Switch space · / }).click()
  // The selected Space's item also names its page and member counts, so the title is matched inside the item.
  await page.getByRole('menuitemradio').filter({ has: page.getByText(title, { exact: true }) }).click()
  await page.getByRole('button', { name: /^Switch space · / }).click()
  await page.getByRole('menuitem', { name: 'Space settings', exact: true }).click()
  await page.getByRole('button', { name: 'Manage members', exact: true }).click()
}

/**
 * Wait for the credential form that opens by itself while the browser has no member, for the named Space.
 * @param page - loaded Web browser.
 * @param title - Space title shown in the form.
 * @returns the opened credential form.
 */
export async function openSpaceMemberSignIn(page: Page, title: string): Promise<Locator> {
  const form = page.getByRole('dialog', { name: `Sign in to ${title}`, exact: true })
  const first = page.getByRole('dialog', { name: /^Sign in to / })
  await first.waitFor()
  if (await form.count() === 0) {
    // The Space in front asked first; choosing another one asks for that one.
    await page.keyboard.press('Escape')
    await first.waitFor({ state: 'detached' })
    await page.getByRole('button', { name: /^Switch space · / }).click()
    await page.getByRole('menuitemradio').filter({ has: page.getByText(title, { exact: true }) }).click()
  }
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
