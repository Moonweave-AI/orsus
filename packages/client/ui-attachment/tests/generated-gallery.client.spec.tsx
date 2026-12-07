// @vitest-environment jsdom
/** Generated-image grid: Factory registration, localized title, grid cells, and failure retry. */
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { AttachmentId, type ImageAttachmentRef } from '@moonweaveai/cantilune-attachment'
import type { PropsRenderFactories, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type { ToolCallOwnerProps } from '@moonweaveai/cantilune-client-ui-tool/client'
import { SlotTestRuntime } from '@moonweaveai/cantilune-client-test-runtime'
import { LocaleRuntime } from '@moonweaveai/cantilune-client-locale/client'
import { useDisclosure } from '@moonweaveai/cantilune-client-ui-chat/src/client/chat/use-disclosure.ts'
import { SessionId } from '@moonweaveai/cantilune-session/types'
import { PartialArguments } from '@moonweaveai/cantilune-util-values'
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

async function mount(language: 'en' | 'zh') {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  locale.setLocale(language)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  await runtime.mount(attachmentPlugin)
  return runtime
}

async function bench(language: 'en' | 'zh', loadImage: (attachment: ImageAttachmentRef) => Promise<string>) {
  const runtime = await mount(language)
  const images = [image('a'), image('b'), image('c')].map(attachment => ({ attachment }))
  await runtime.root.declare({}, ({ renderFactorySlot }: PropsRuntime<'root'> & PropsRenderFactories) =>
    renderFactorySlot('attachment.gallery.content', { images, loadImage }))
  return runtime.renderRoot()
}

type ToolResult = Extract<ToolCallOwnerProps, { phase: 'result' }>['block']

async function toolCards(
  toolName: string, content: ToolResult['content'], language: 'en' | 'zh' = 'zh', error?: ToolResult['error'],
) {
  const runtime = await mount(language)
  const sessionId = SessionId('media-tool-cards')
  await runtime.sessions.add({ id: sessionId })
  const session = runtime.sessions.retainFor(runtime.ctx, sessionId)
  const loadImage = vi.fn(async (attachment: ImageAttachmentRef) => `blob:${attachment.name}`)
  const argsRaw = '{}'
  const args = PartialArguments.fromText(argsRaw)
  const common = { toolName, useDisclosure, loadImage, openFile: vi.fn() }
  const running: ToolCallOwnerProps = {
    ...common, callId: 'running', phase: 'start',
    block: { phase: 'start', callId: 'running', name: toolName, args, argsRaw, turn: 1, step: 1, time: 1, subCalls: [] },
  }
  const settled: ToolCallOwnerProps = {
    ...common, callId: 'settled', phase: 'result',
    block: {
      kind: 'tool-result', callId: 'settled', name: toolName, args, call: { name: toolName, argsRaw },
      seq: 1, time: 2, callTime: 1, content, isError: error !== undefined, subCalls: [],
      ...error === undefined ? {} : { error },
    },
  }
  await runtime.root.declare({
    'tool.call.toolview': { kind: 'keyed', scope: 'session' },
  }, ({ renderSlot, SessionProvider }) => <SessionProvider session={session}>
    <div data-testid="running">{renderSlot('tool.call.toolview', running, { entryKey: toolName })}</div>
    <div data-testid="settled">{renderSlot('tool.call.toolview', settled, { entryKey: toolName })}</div>
  </SessionProvider>)
  return { view: runtime.renderRoot(), loadImage }
}

describe('generated-image gallery', () => {
  it('shows a two-image grid when the registered image_generate tool card opens', async () => {
    const { view, loadImage } = await toolCards('image_generate', [
      { type: 'image', attachment: image('a') },
      { type: 'image', attachment: image('b') },
    ])
    expect(loadImage).not.toHaveBeenCalled()
    fireEvent.click(view.getByRole('button', { name: '图片已生成' }))
    const gallery = within(view.getByRole('region', { name: '生成了 2 张图片' }))
    expect(await gallery.findByAltText('a.png')).toBeTruthy()
    expect(await gallery.findByAltText('b.png')).toBeTruthy()
    expect(loadImage.mock.calls).toEqual([[image('a')], [image('b')]])
  })

  it.each([
    ['image_generate', '生成图片', '图片已生成'],
    ['image_edit', '编辑图片', '图片已编辑'],
    ['speech_synthesize', '合成语音', '语音已合成'],
  ])('localizes the running and result titles for %s', async (toolName, running, settled) => {
    const { view } = await toolCards(toolName, [])
    expect(within(view.getByTestId('running')).getByText(running)).toBeTruthy()
    expect(within(view.getByTestId('settled')).getByText(settled)).toBeTruthy()
  })

  it.each([
    ['en', 'Generate images · Stopped'],
    ['zh', '生成图片 · 已停止'],
  ] as const)('shows the localized stopped title for an interrupted image call in %s', async (language, title) => {
    const { view } = await toolCards('image_generate', [], language, { name: 'Interrupted', code: 'interrupted' })
    expect(within(view.getByTestId('settled')).getByText(title)).toBeTruthy()
  })

  it('shows the failure title for a provider error', async () => {
    const { view } = await toolCards('image_generate', [], 'en', { name: 'MediaError', code: 'MEDIA_PROVIDER_FAILED' })
    expect(within(view.getByTestId('settled')).getByText('Generate images failed')).toBeTruthy()
  })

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
