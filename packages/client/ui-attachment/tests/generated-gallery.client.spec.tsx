// @vitest-environment jsdom
/** Generated-image grid: Factory registration, localized title, grid cells, and failure retry. */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { AttachmentId, type ImageAttachmentRef } from '@moonweaveai/dsh-attachment'
import type { PropsRenderFactories, PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import * as attachmentPlugin from '../src/client/index.ts'
import { en, zh } from '../src/client/locales.ts'
import { ImageGrid } from '../src/ImageGrid.tsx'

afterEach(cleanup)

const labels = {
  image: 'i', open: 'o', openNamed: (label: string) => label, loading: 'l', loadFailed: 'f', lightbox: { dialog: 'd', close: 'c' },
}

const image = (id: string): ImageAttachmentRef => ({
  attachmentId: AttachmentId(`sha256:${id.repeat(64)}`), mediaType: 'image/png', name: `${id}.png`, width: 64, height: 64, bytes: 90,
})

async function bench(language: 'en' | 'zh', loadImage: (attachment: ImageAttachmentRef) => Promise<string>) {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  locale.setLocale(language)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  await runtime.mount(attachmentPlugin)
  const images = [image('a'), image('b'), image('c')].map(attachment => ({ attachment }))
  await runtime.root.declare({}, ({ renderFactorySlot }: PropsRuntime<'root'> & PropsRenderFactories) =>
    renderFactorySlot('attachment.gallery.content', { images, loadImage }))
  return runtime.renderRoot()
}

describe('generated-image gallery', () => {
  it('titles the batch and shows every image in a grid cell, in English', async () => {
    const view = await bench('en', async attachment => `blob:${attachment.name}`)
    expect(view.getByRole('region', { name: '3 generated images' })).toBeTruthy()
    await waitFor(() => { expect(view.getByAltText('c.png')).toBeTruthy() })
    expect(view.container.querySelectorAll('[data-variant="grid"]')).toHaveLength(3)
    fireEvent.click(view.getByRole('button', { name: 'View original: a.png' }))
    expect(view.getByRole('dialog', { name: 'Image preview' })).toBeTruthy()
  })

  it('resolves the title and image controls from the Chinese dictionary', async () => {
    const view = await bench('zh', async attachment => `blob:${attachment.name}`)
    expect(view.getByRole('region', { name: '生成了 3 张图片' })).toBeTruthy()
    await waitFor(() => { expect(view.getByRole('button', { name: '查看原图：a.png' })).toBeTruthy() })
  })

  it('keeps both dictionaries on the same key set', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })

  it('offers a retry in a failed cell without disturbing the other cells', async () => {
    const load = vi.fn(async (attachment: ImageAttachmentRef) => {
      if (attachment.name === 'b.png' && load.mock.calls.length <= 3) throw new Error('offline')
      return `blob:${attachment.name}`
    })
    const view = await bench('en', load)
    const retry = await view.findByRole('button', { name: 'Failed to load. Click to retry' })
    expect(retry.getAttribute('data-variant')).toBe('grid')
    fireEvent.click(retry)
    await waitFor(() => { expect(view.getByAltText('b.png')).toBeTruthy() })
    expect(view.getByAltText('a.png')).toBeTruthy()
  })

  it('shows a local preview cell without loading it', () => {
    const load = vi.fn(async () => 'blob:unused')
    const view = render(<ImageGrid images={[{ preview: { url: 'blob:local', name: 'local.png' } }]} load={load} title="one" labels={labels} />)
    expect(view.getByAltText('local.png')).toBeTruthy()
    expect(load).not.toHaveBeenCalled()
  })

  it('renders nothing for an empty batch', () => {
    const view = render(<ImageGrid images={[]} load={async () => 'blob:x'} title="none" labels={labels} />)
    expect(view.container.firstChild).toBeNull()
  })
})
