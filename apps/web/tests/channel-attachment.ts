/** Browser coverage for an image selected from the native channel attachment action. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { expect } from 'vitest'

export const channelAttachmentName = 'release-checklist.png'

/**
 * Attach a document, read it back from the posted message, and leave its authorized preview open.
 * @param page - signed-in member's channel.
 * @param screenshotDir - optional directory for the attachment preview evidence.
 * @returns the displayed blob URL for checking its lifetime after membership revocation.
 */
export async function checkChannelAttachment(page: Page, screenshotDir?: string): Promise<string> {
  const name = channelAttachmentName
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  const selection = page.waitForEvent('filechooser')
  await page.getByRole('menuitem', { name: 'Upload files' }).click()
  await (await selection).setFiles({ name, mimeType: 'image/png', buffer: bytes })
  await page.getByRole('button', { name: 'Remove ' + name }).waitFor()
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await page.getByRole('button', { name: 'Open ' + name }).click()
  const preview = page.getByRole('dialog', { name })
  const image = preview.getByRole('img', { name, exact: true })
  await expect.poll(() => image.evaluate(node => node instanceof HTMLImageElement ? node.naturalWidth : 0)).toBe(1)
  const link = preview.getByRole('link', { name: 'Download ' + name })
  await link.waitFor()
  const url = await link.getAttribute('href')
  if (!url?.startsWith('blob:')) throw new Error('Missing attachment download URL')
  const downloading = page.waitForEvent('download')
  await link.click()
  const download = await downloading
  expect(download.suggestedFilename()).toBe(name)
  const saved = await download.path()
  if (saved === null) throw new Error('Attachment download did not complete')
  expect(await readFile(saved)).toEqual(bytes)
  if (screenshotDir) await page.screenshot({ path: join(screenshotDir, 'channel-attachment.png') })
  return url
}
