/** Real FileReader, image decoding, pointer input, and Canvas encoding for account avatar crops. */
import { join } from 'node:path'
import { build } from 'vite'
import { chromium, type Page } from 'playwright'
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { REPO_ROOT, newEnglishPage } from './support.ts'

/** Compile the production component; the fixture owns only its local profile state. */
async function compileProfile(): Promise<{ script: string; css: string }> {
  const source = (file: string): string => JSON.stringify(join(REPO_ROOT, 'packages/client', file).replaceAll('\\', '/'))
  const entry = join(REPO_ROOT, 'apps/web/profile-home-fixture.tsx').replaceAll('\\', '/')
  const code = `
    import React, { useState } from 'react'
    import { createRoot } from 'react-dom/client'
    import { ProfileHome } from ${source('ui-settings-account/src/client/ProfileHome.tsx')}
    import { en } from ${source('ui-settings-account/src/client/locales.ts')}
    import ${source('ui-theme/src/styles/base.css')}
    import ${source('ui-theme/src/styles/design-platform.css')}
    const loadUsage = async () => ({ points: [], calls: [], messages: [], days: [], longestTaskMs: 0 })
    function Profile() {
      const [name, setName] = useState('Ada')
      const [avatar, setAvatar] = useState(null)
      const [failedAvatar, setFailedAvatar] = useState(null)
      const [saves, setSaves] = useState(0)
      return <main>
        <ProfileHome loadUsage={loadUsage} name={name} contact="ada@example.com" avatar={undefined}
          avatarFailed={setFailedAvatar} t={key => en[key]}
          updateProfile={async change => {
            if (change.name !== undefined) setName(change.name)
            if (change.avatar !== undefined) { setAvatar(change.avatar); setSaves(count => count + 1) }
          }} />
        <output data-saves>{saves}</output>
        <output data-avatar-failure>{failedAvatar === null ? '' : 'failed'}</output>
        {avatar !== null && <img alt="Saved avatar" src={avatar} />}
      </main>
    }
    createRoot(document.getElementById('root')).render(<Profile />)
  `
  const result = await build({
    configFile: false, root: join(REPO_ROOT, 'apps/web'), logLevel: 'error',
    plugins: [{
      name: 'profile-home-fixture',
      resolveId(id) { if (id === entry) return entry },
      load(id) { if (id === entry) return code },
    }],
    esbuild: { jsx: 'automatic', jsxDev: false },
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: { write: false, minify: false, lib: { entry, name: 'ProfileHomeFixture', formats: ['iife'] } },
  })
  if ('on' in result) throw new Error('expected an in-memory build, not a watcher')
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(bundle => bundle.output)
  return {
    script: outputs.flatMap(output => output.type === 'chunk' ? [output.code] : []).join('\n'),
    css: outputs.flatMap((output) => {
      if (output.type !== 'asset' || !output.fileName.endsWith('.css')) return []
      return [typeof output.source === 'string' ? output.source : new TextDecoder().decode(output.source)]
    }).join('\n'),
  }
}

const stripes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200">'
  + '<path fill="#f00" d="M0 0h200v200H0z"/><path fill="#00f" d="M200 0h200v200H200z"/></svg>')

/** Read pixels from the saved JPEG after the browser has independently decoded it. */
async function savedPixels(page: Page) {
  return page.getByRole('img', { name: 'Saved avatar' }).evaluate(async (element) => {
    if (!(element instanceof HTMLImageElement)) throw new Error('saved avatar is not an image')
    await element.decode()
    const canvas = document.createElement('canvas')
    canvas.width = element.naturalWidth
    canvas.height = element.naturalHeight
    const context = canvas.getContext('2d')
    if (context === null) throw new Error('Chromium did not provide a 2D Canvas context')
    context.drawImage(element, 0, 0)
    return {
      width: element.naturalWidth, height: element.naturalHeight,
      type: element.src.slice(0, 23), length: element.src.length,
      left: [...context.getImageData(24, 96, 1, 1).data], right: [...context.getImageData(168, 96, 1, 1).data],
    }
  })
}

describe('account avatar crop in Chromium', () => {
  let fixture: Awaited<ReturnType<typeof compileProfile>>
  beforeAll(async () => { fixture = await compileProfile() })

  async function openProfile(): Promise<Page> {
    const browser = await chromium.launch({ headless: true })
    onTestFinished(() => browser.close())
    const page = await newEnglishPage(browser)
    const failures: string[] = []
    page.on('pageerror', (error) => { failures.push(error.message) })
    onTestFinished(() => { expect(failures).toEqual([]) })
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>')
    await page.addStyleTag({ content: fixture.css })
    await page.addScriptTag({ content: fixture.script })
    await page.getByRole('button', { name: 'Ada', exact: true }).waitFor()
    return page
  }

  /** Open the picture dialog at the own image. */
  async function openOwnImage(page: Page) {
    await page.getByRole('button', { name: 'Edit picture' }).click()
    const dialog = page.getByRole('dialog', { name: 'Your picture' })
    await dialog.getByRole('button', { name: 'Your image' }).click()
    return { dialog, file: dialog.locator('input[type="file"]'), save: dialog.getByRole('button', { name: 'Use this picture', exact: true }) }
  }

  it('decodes an upload, keeps the center, and saves a bounded JPEG with the selected pixels', async () => {
    const page = await openProfile()
    const { dialog, file, save } = await openOwnImage(page)
    await file.setInputFiles({ name: 'stripes.svg', mimeType: 'image/svg+xml', buffer: stripes })
    const frame = dialog.locator('[title="Drag to move"]')
    await frame.waitFor()
    expect(await frame.locator('img').evaluate((image) => {
      if (!(image instanceof HTMLImageElement)) throw new Error('chosen image is missing')
      return [image.naturalWidth, image.naturalHeight]
    })).toEqual([400, 200])
    await save.click()
    await dialog.waitFor({ state: 'hidden' })
    expect(await page.locator('[data-saves]').textContent()).toBe('1')
    const centered = await savedPixels(page)
    expect(centered).toMatchObject({ width: 192, height: 192, type: 'data:image/jpeg;base64,' })
    expect(centered.length).toBeLessThan(180_000)
    expect(centered.left[0]).toBeGreaterThan(240)
    expect(centered.left[2]).toBeLessThan(15)
    expect(centered.right[0]).toBeLessThan(15)
    expect(centered.right[2]).toBeGreaterThan(240)

    const again = await openOwnImage(page)
    await again.file.setInputFiles({ name: 'stripes.svg', mimeType: 'image/svg+xml', buffer: stripes })
    const slider = again.dialog.getByRole('slider', { name: 'Zoom' })
    await slider.focus()
    await slider.press('End')
    expect(await slider.inputValue()).toBe('3')
    const bounds = await again.dialog.locator('[title="Drag to move"]').boundingBox()
    if (bounds === null) throw new Error('picture frame is not visible')
    await page.mouse.move(bounds.x + 10, bounds.y + 66)
    await page.mouse.down()
    await page.mouse.move(bounds.x + 130, bounds.y + 66, { steps: 12 })
    await page.mouse.up()
    await slider.focus()
    await slider.press('Home')
    expect(await slider.inputValue()).toBe('1')
    await again.save.click()
    await again.dialog.waitFor({ state: 'hidden' })
    expect(await page.locator('[data-saves]').textContent()).toBe('2')
    const moved = await savedPixels(page)
    expect(moved.left[0]).toBeGreaterThan(240)
    expect(moved.right[0]).toBeGreaterThan(240)
    expect(moved.right[2]).toBeLessThan(15)
    expect(moved.length).toBeLessThan(180_000)
  })

  it('explains a file that is no image and keeps cancelled pictures out of the saved profile', async () => {
    const page = await openProfile()
    const { dialog, file } = await openOwnImage(page)
    for (const unreadable of [
      { name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image') },
      { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('invalid PNG bytes') },
    ]) {
      await file.setInputFiles(unreadable)
      await dialog.getByRole('alert').waitFor()
      expect(await dialog.locator('[title="Drag to move"]').count()).toBe(0)
    }
    await file.setInputFiles({ name: 'stripes.svg', mimeType: 'image/svg+xml', buffer: stripes })
    await dialog.locator('[title="Drag to move"]').waitFor()
    expect(await dialog.getByRole('alert').count()).toBe(0)
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    expect(await page.locator('[data-saves]').textContent()).toBe('0')
    expect(await page.getByRole('img', { name: 'Saved avatar' }).count()).toBe(0)
  })
})
