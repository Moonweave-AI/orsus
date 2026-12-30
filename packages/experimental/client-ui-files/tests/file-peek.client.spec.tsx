// @vitest-environment jsdom
/** Multi-format FilePeek, upgraded ImageView, and SidePeek entity-open routing tests for client-ui-files. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { EntityRegistryService } from '@moonweaveai/orsus-client-ui-entity-surface/client'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { ImageView } from '../src/client/Editor.tsx'
import { classifyFilePreview, FilePeek, FilePreview, parseDelimitedTable } from '../src/client/FilePeek.tsx'
import { apply, FILES_PANEL_ID, inject } from '../src/client/index.ts'
import type { FNode } from '../src/client/data.ts'
import { en, type FilesKey } from '../src/client/locales.ts'
import { bindRuntime, FilesProvider, type FileBinaryPayload, type FileOfficePreview, type Translate } from '../src/client/runtime.tsx'
import { resetFsState } from '../src/client/store.ts'

const eid = (value: string): EntityId => value as EntityId
const t: Translate = (key: FilesKey, params) =>
  en[key].replace(/\{(\w+)\}/g, (_m, k: string) => String(params?.[k] ?? ''))

let unbind: (() => void) | undefined

afterEach(() => {
  cleanup()
  unbind?.()
  unbind = undefined
  resetFsState()
  vi.restoreAllMocks()
})

function makeWs(items: readonly FNode[]) {
  const fileView = { status: 'ready' as const, items, byId: new Map(items.map(n => [n.id, n])) }
  return {
    view: () => fileView,
    all: () => items,
    getSnapshot: () => ({ link: 'live' as const, kinds: { file: fileView } }),
    subscribe: () => () => undefined,
    read: vi.fn(async (_kind: string, id: string) => {
      const hit = items.find(n => n.id === id)
      return hit === undefined ? { ok: false as const } : { ok: true as const, value: hit }
    }),
  }
}

describe('FilePeek multi-format preview engine', () => {
  it('classifies markdown, code, csv, pdf, office, image, audio, and video formats accurately', () => {
    expect(classifyFilePreview('README.mdx')).toBe('markdown')
    expect(classifyFilePreview('schema.sql')).toBe('code')
    expect(classifyFilePreview('metrics.tsv')).toBe('csv')
    expect(classifyFilePreview('spec.pdf')).toBe('pdf')
    expect(classifyFilePreview('budget.xlsx')).toBe('office')
    expect(classifyFilePreview('hero.webp')).toBe('image')
    expect(classifyFilePreview('podcast.mp3')).toBe('audio')
    expect(classifyFilePreview('demo.mp4')).toBe('video')
    expect(parseDelimitedTable('\uFEFF"姓名,头衔","部门"\r\n"张三","工程"\r\n', ',').rows).toEqual([
      ['姓名,头衔', '部门'],
      ['张三', '工程'],
    ])
  })

  it('previews Markdown with Preview/Raw toggle, syntax-highlighted Code with line numbers & Copy, and CSV tables', async () => {
    const mdNode: FNode = {
      id: eid('f-md'),
      rev: 1,
      name: 'guide.md',
      kind: 'md',
      parent: null,
      size: 120,
      mod: 1000,
      body: '# Launch Guide\n\n- Check readiness\n- Ship safely',
    }
    const codeNode: FNode = {
      id: eid('f-sql'),
      rev: 1,
      name: 'query.sql',
      kind: 'text',
      parent: null,
      size: 64,
      mod: 1000,
      body: 'SELECT id, title\nFROM tasks\nWHERE status = \'done\';',
    }
    const csvNode: FNode = {
      id: eid('f-csv'),
      rev: 1,
      name: 'scores.csv',
      kind: 'csv',
      parent: null,
      size: 80,
      mod: 1000,
      body: 'Name,Score,Note\nAlice,98,"Top, steady"\nBob,91,Good',
    }
    const ws = makeWs([mdNode, codeNode, csvNode])
    const openInFiles = vi.fn()
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

    unbind = bindRuntime({
      ws: ws as never,
      readBody: async id => [mdNode, codeNode, csvNode].find(n => n.id === id)?.body,
      openFilesPage: vi.fn(),
      locale: () => 'en',
      t,
    })

    // Markdown preview + toggle to Raw
    const { container, rerender } = render(
      <FilePeek id={'f-md' as never} ws={ws as never} t={t} openInFiles={openInFiles} />,
    )
    expect(container.querySelector('[data-file-peek-markdown]')).not.toBeNull()
    expect(container.textContent).toContain('Launch Guide')
    fireEvent.click(screen.getByRole('tab', { name: en['peek.modeRaw'] }))
    expect(container.querySelector('[data-file-peek-code]')).not.toBeNull()
    expect(container.textContent).toContain('# Launch Guide')

    // SQL code viewer with line numbers and Copy button
    rerender(<FilePeek id={'f-sql' as never} ws={ws as never} t={t} openInFiles={openInFiles} />)
    expect(container.querySelector('[data-file-peek-code]')).not.toBeNull()
    expect(container.textContent).toContain('SELECT id, title')
    fireEvent.click(screen.getByRole('button', { name: en['peek.copy'] }))
    await waitFor(() => { expect(writeText).toHaveBeenCalledWith(codeNode.body) })

    // CSV interactive table preview
    rerender(<FilePeek id={'f-csv' as never} ws={ws as never} t={t} openInFiles={openInFiles} />)
    expect(container.querySelector('[data-file-peek-table]')).not.toBeNull()
    expect(screen.getByText('Top, steady')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['peek.openInFiles'] }))
    expect(openInFiles).toHaveBeenCalledWith('f-csv')
  })

  it('previews PDF, Office (.xlsx), Images with lightbox zoom, Audio, and Video via real binary payloads', async () => {
    const pdfNode: FNode = { id: eid('f-pdf'), rev: 1, name: 'report.pdf', kind: 'text', parent: null, size: 4096, mod: 1000 }
    const xlsxNode: FNode = { id: eid('f-xlsx'), rev: 1, name: 'metrics.xlsx', kind: 'text', parent: null, size: 4096, mod: 1000 }
    const imgNode: FNode = { id: eid('f-img'), rev: 1, name: 'diagram.png', kind: 'image', parent: null, size: 2048, mod: 1000 }
    const audioNode: FNode = { id: eid('f-mp3'), rev: 1, name: 'clip.mp3', kind: 'text', parent: null, size: 8192, mod: 1000 }
    const videoNode: FNode = { id: eid('f-mp4'), rev: 1, name: 'walkthrough.mp4', kind: 'text', parent: null, size: 65536, mod: 1000 }
    const silent: FNode = { ...audioNode, id: eid('f-no-audio'), name: 'lost.mp3' }
    const blank: FNode = { ...videoNode, id: eid('f-no-video'), name: 'lost.mp4' }
    const opaque: FNode = { ...videoNode, id: eid('f-bin'), name: 'archive', kind: 'folder' }
    const ws = makeWs([pdfNode, xlsxNode, imgNode, audioNode, videoNode, silent, blank, opaque])

    const payloads: Record<string, FileBinaryPayload> = {
      'f-pdf': { url: 'blob:pdf-1', mime: 'application/pdf' },
      'f-xlsx': { url: 'blob:xlsx-1', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', base64: 'UEs=' },
      'f-img': { url: 'data:image/png;base64,iVBORw0KGgo=', mime: 'image/png' },
      'f-mp3': { url: 'blob:audio-1', mime: 'audio/mpeg' },
      'f-mp4': { url: 'blob:video-1', mime: 'video/mp4' },
    }
    const officeResult: FileOfficePreview = {
      format: 'xlsx',
      sheets: [{ name: 'Summary', rows: [['Metric', 'Value'], ['Latency', '12ms']] }],
    }

    const openWithSystemApp = vi.fn<(path: string) => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    unbind = bindRuntime({
      ws: ws as never,
      openWithSystemApp,
      readBody: async () => undefined,
      readBinary: async id => payloads[id],
      previewOffice: async () => officeResult,
      openFilesPage: vi.fn(),
      locale: () => 'en',
      t,
    })

    // PDF iframe + zoom
    const { container, rerender } = render(
      <FilePeek id={'f-pdf' as never} ws={ws as never} t={t} openInFiles={vi.fn()} />,
    )
    await waitFor(() => { expect(container.querySelector('[data-file-peek-pdf] iframe')).not.toBeNull() })
    expect(container.querySelector('iframe')?.getAttribute('src')).toBe('blob:pdf-1')

    // Office xlsx table
    rerender(<FilePeek id={'f-xlsx' as never} ws={ws as never} t={t} openInFiles={vi.fn()} />)
    await waitFor(() => { expect(container.querySelector('[data-file-peek-office="xlsx"]')).not.toBeNull() })
    expect(screen.getByText('Latency')).toBeTruthy()
    expect(screen.getByText('12ms')).toBeTruthy()

    rerender(<FilePreview id="f-xlsx" ws={ws as never} t={t} />)
    expect(await screen.findByText('Latency')).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['peek.openInFiles'] })).toBeNull()
    expect(openWithSystemApp).not.toHaveBeenCalled()

    // Image real <img> + lightbox zoom + Escape close
    rerender(<FilePeek id={'f-img' as never} ws={ws as never} t={t} openInFiles={vi.fn()} />)
    const imgEl = await screen.findByRole('img', { name: 'diagram.png' })
    expect(imgEl.tagName).toBe('IMG')
    expect(imgEl.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')
    fireEvent.click(imgEl)
    expect(screen.getByRole('dialog', { name: 'diagram.png' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'diagram.png' })).toBeNull()

    // Audio & Video players
    rerender(<FilePeek id={'f-mp3' as never} ws={ws as never} t={t} openInFiles={vi.fn()} />)
    await waitFor(() => { expect(container.querySelector('audio')?.getAttribute('src')).toBe('blob:audio-1') })

    rerender(<FilePeek id={'f-mp4' as never} ws={ws as never} t={t} openInFiles={vi.fn()} />)
    await waitFor(() => { expect(container.querySelector('video')?.getAttribute('src')).toBe('blob:video-1') })

    // Media without readable bytes, and a format with no preview, say so instead of showing a player.
    for (const [id, message] of [
      ['f-no-audio', en['peek.mediaUnavailable']], ['f-no-video', en['peek.mediaUnavailable']], ['f-bin', en['peek.binaryUnavailable']],
    ] as const) {
      rerender(<FilePeek id={id as never} ws={ws as never} t={t} openInFiles={vi.fn()} />)
      await waitFor(() => { expect(container.textContent).toContain(message) })
      expect(container.querySelector('audio, video')).toBeNull()
    }

    // A file without a preview opens in its system app, and a refusal is said in place.
    const openInApp = (): void => { fireEvent.click(screen.getByRole('button', { name: en['openWithSystemApp'] })) }
    openInApp()
    expect((await screen.findByRole('alert')).textContent).toBe(en['openInAppUnavailable'])
    openInApp()
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
    expect(openWithSystemApp.mock.calls).toEqual([['archive'], ['archive']])

    // ImageView error fallback renders cleanly when image load fails
    cleanup()
    render(
      <FilesProvider t={t}>
        <ImageView file={imgNode} src="https://invalid.example/broken.png" />
      </FilesProvider>,
    )
    const broken = screen.getByRole('img', { name: 'diagram.png' })
    fireEvent.error(broken)
    expect(screen.getByText(en['peek.imageUnavailable'])).toBeTruthy()
  })

  it('routes file entity chip clicks in peek mode to SidePeek when sidePeek is mounted, and main mode to Files panel', async () => {
    const ctx = new Context()
    const selectPanel = vi.fn()
    const sidePeekOpen = vi.fn(() => true)
    const sidePeekRegister = vi.fn(() => () => undefined)
    const registry = new EntityRegistryService()
    const items: FNode[] = [
      { id: eid('file-1'), rev: 1, name: 'spec.md', kind: 'md', parent: null, size: 100, mod: 1000, body: '# Spec' },
    ]
    ctx.provide('layout', { selectPanel } as never)
    ctx.provide('breadcrumbs', { register: () => () => undefined } as never)
    ctx.provide('workspaceStore', makeWs(items) as never)
    ctx.provide('remote', { $on: () => () => {}, workspace: { get: () => Promise.resolve({ ok: false }) } } as never)
    ctx.provide('remote.workspace', {} as never)
    ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => ({ revision: 0, signal: undefined }), subscribe: () => () => {} } as never)
    ctx.provide('entityRegistry', registry)
    ctx.provide('sidePeek', { register: sidePeekRegister, open: sidePeekOpen } as never)
    const locale = new LocaleRuntime(ctx)
    locale.setLocale('en')
    ctx.provide('locale', locale)
    await ctx.plugin(SlotRegistry).await()
    vi.spyOn(ctx.slots, 'register').mockImplementation((() => () => {}) as never)
    vi.spyOn(ctx.slots, 'inject').mockImplementation(((_name: string, factory: () => () => void) => factory()) as never)

    const fork = ctx.plugin({ inject: [...inject], apply })
    await fork.await()

    const fileAdapter = registry.getAdapter('file')!
    fileAdapter.open!({ kind: 'file', id: 'file-1' }, 'peek')
    expect(sidePeekOpen).toHaveBeenCalledWith({ kind: 'file', id: 'file-1' })
    expect(selectPanel).not.toHaveBeenCalled()

    fileAdapter.open!({ kind: 'file', id: 'file-1' }, 'main')
    expect(selectPanel).toHaveBeenCalledWith(FILES_PANEL_ID)

    await fork.dispose()
  })

  it('keeps a fixed-height preview stage and stable Copy/Download actions while loading text', async () => {
    let resolveBody: (value: string | undefined) => void = () => undefined
    const slowNode: FNode = { id: eid('f-slow'), rev: 1, name: 'pending.ts', kind: 'text', parent: null, size: 96, mod: 1000 }
    const ws = makeWs([slowNode])
    ws.read.mockImplementation(() => new Promise((resolve) => {
      void resolve
    }))
    unbind = bindRuntime({
      ws: ws as never,
      readBody: () => new Promise<string | undefined>((resolve) => { resolveBody = resolve }),
      openFilesPage: vi.fn(),
      locale: () => 'en',
      t,
    })

    const { container } = render(
      <FilePeek id={'f-slow' as never} ws={ws as never} t={t} openInFiles={vi.fn()} />,
    )
    expect(container.querySelector('[data-file-peek-stage]')).not.toBeNull()
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en['peek.copy'] }).disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.download }).disabled).toBe(true)

    resolveBody('export const ready = true\n')
    await waitFor(() => { expect(container.querySelector('[data-file-peek-code]')).not.toBeNull() })
    expect(container.querySelector('[data-file-peek-stage]')).not.toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en['peek.copy'] }).disabled).toBe(false)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.download }).disabled).toBe(false)
  })
})
