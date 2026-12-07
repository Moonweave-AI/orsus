// @vitest-environment jsdom
/** Space file previews read durable bytes and keep actions bound to the selected revision. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { contentReferenceLink, parseContentReferenceLink } from '@moonweaveai/cantilune-space/references'
import { SpacePage, type SpacePageProps, type SpaceTranslate } from '../src/client/SpacePage.tsx'
import { en } from '../src/client/locales.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { api } from './space-api.ts'

const cleanups: (() => Promise<void>)[] = []
/** Raised hook budget a coverage lane sets through DSH_COVERAGE_TEST_TIMEOUT_MS; absent outside coverage runs. */
const laneBudget = Number(process.env.DSH_COVERAGE_TEST_TIMEOUT_MS)
const hookTimeout = Math.max(15_000, Number.isFinite(laneBudget) ? laneBudget : 0)
afterEach(async () => {
  const failures: unknown[] = []
  try {
    try { cleanup() } catch (error) { failures.push(error) }
    for (const close of cleanups.splice(0).reverse()) {
      try { await close() } catch (error) { failures.push(error) }
    }
  } finally { vi.unstubAllEnvs() }
  if (failures.length > 0) throw new AggregateError(failures, 'File preview fixture cleanup failed')
}, hookTimeout)

const translate: SpaceTranslate = (key, values) => {
  let label: string = en[key]
  for (const [name, value] of Object.entries(values ?? {})) label = label.replaceAll(`{${name}}`, String(value))
  return label
}

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'cantilune-preview-blobs-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  vi.stubEnv('DSH_HOME', home)
  const host = await api()
  const pending: Promise<unknown>[] = []
  const track = <T,>(work: Promise<T>): Promise<T> => {
    pending.push(work)
    return work
  }
  cleanups.push(async () => {
    while (pending.length > 0) await Promise.allSettled(pending.splice(0))
    await host.dispose()
  })
  const space = await host.space.createSpace('File previews')
  const store = new SpaceScreenStore({ ...host.api, cite: request => track(host.api.cite(request)),
    setCursor: request => track(host.api.setCursor(request)) })
  const boundActions = createSpaceActions(store)
  const actions: typeof boundActions = {
    ...boundActions,
    comment: (...args) => track(boundActions.comment(...args)),
  }
  await store.refresh()
  const unused = (): never => { throw new Error('This preview does not open another surface') }
  const resolveContentReference: SpacePageProps['resolveContentReference'] = reference =>
    host.ctx.spaceController.resolveContentReference({ actorId: store.getSnapshot().actorId ?? 'owner', reference })
  const show = (renderFactorySlot: SpacePageProps['renderFactorySlot'] = unused) => render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
    useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
    requestNativeReview={unused} controlNativeProject={unused} openTeamCollaboration={unused}
    resolveContentReference={resolveContentReference}
    loadContentReferences={(query, parent) => host.ctx.spaceController.referenceCandidates({
      actorId: store.getSnapshot().actorId ?? 'owner', spaceId: space.id, query, ...(parent === undefined ? {} : { parent }),
    })}
    openGraphDataReference={unused}
    openContentReference={url => track((async () => {
      const reference = parseContentReferenceLink(url)
      if (reference === null) throw new Error('A retained page reference is required')
      const resolved = await resolveContentReference(reference)
      if (resolved.kind !== 'page') throw new Error('The reference must resolve to a page')
      await store.selectPage(resolved.reference.pageId)
    })())}
    loadDirectories={unused} pickDirectory={unused} loadPermissionPresets={host.loadPermissionPresets}
    renderSlot={unused} renderFactorySlot={renderFactorySlot} loadModels={unused}
    actions={actions} t={translate}
    useViewRendererKinds={selector => selector([])}
    useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
    openPage={(id) => { void track(store.selectPage(id)) }} openSession={unused} startChat={unused}
  />)
  const upload = (fileName: string, mediaType: string, bytes: Buffer) => host.space.upload({
    spaceId: space.id, parentId: null, fileName, mediaType, data: bytes.toString('base64'), authorId: 'owner',
  })
  const select = (pageId: string) => act(async () => { await store.selectPage(pageId) })
  const sendComment = async (body: string, pageId: string, revisionId: string, anchorUnit: string, anchor: string) => {
    const input = await screen.findByRole('textbox', { name: en['comment.placeholder'] })
    const form = input.closest('form')
    if (form === null) throw new Error('The discussion form is required')
    fireEvent.change(input, { target: { value: body } })
    fireEvent.click(within(form).getByRole('button', { name: en['comment.send'] }))
    const comment = expect.objectContaining({ pageId, revisionId, body, anchor, anchorUnit }) as object
    await waitFor(() => {
      expect(store.getSnapshot().snapshot?.comments).toContainEqual(comment)
    })
    expect(host.space.snapshot(space.id).comments).toContainEqual(comment)
  }
  return { host, space, store, show, upload, select, sendComment }
}

function pdfPage(): Buffer {
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  const stream = 'BT /F1 12 Tf 10 50 Td (Selected report text) Tj ET\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 72] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ]
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length)
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  const xref = pdf.length
  pdf += 'xref\n0 6\n0000000000 65535 f \n'
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
  return Buffer.from(`${pdf}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
}

function silentWave(): Buffer {
  const samples = 8_000
  const file = Buffer.alloc(44 + samples, 128)
  file.write('RIFF', 0); file.writeUInt32LE(file.length - 8, 4); file.write('WAVEfmt ', 8)
  file.writeUInt32LE(16, 16); file.writeUInt16LE(1, 20); file.writeUInt16LE(1, 22)
  file.writeUInt32LE(samples, 24); file.writeUInt32LE(samples, 28); file.writeUInt16LE(1, 32); file.writeUInt16LE(8, 34)
  file.write('data', 36); file.writeUInt32LE(samples, 40)
  return file
}

it('downloads the original PDF and attaches page and text comments to its fixed revision', async () => {
  const { upload, select, show, sendComment } = await fixture()
  const bytes = pdfPage()
  const { page, revision } = await upload('report.pdf', 'application/pdf', bytes)
  await select(page.id)
  show()
  const src = `data:application/pdf;base64,${bytes.toString('base64')}`
  expect(screen.getByTitle(page.title).getAttribute('src')).toBe(src)
  const download = screen.getByRole('link', { name: en['file.download'] })
  expect(download.getAttribute('download')).toBe(page.title)
  expect(download.getAttribute('href')).toBe(src)
  fireEvent.click(screen.getByText(en['file.pdfText']))
  const number = screen.getByLabelText(en['file.page'])
  const selected = screen.getByRole('textbox', { name: en['file.pdfText'] })
  fireEvent.blur(number)
  fireEvent.blur(selected)
  expect(screen.queryByLabelText(en['comment.placeholder'])).toBeNull()
  fireEvent.change(number, { target: { value: '1' } })
  fireEvent.blur(number)
  await sendComment('Check this page.', page.id, revision.id, 'page', '1')
  fireEvent.click(screen.getByRole('button', { name: en['comment.close'] }))
  fireEvent.change(selected, { target: { value: 'Selected report text' } })
  fireEvent.blur(selected)
  await sendComment('Verify the excerpt.', page.id, revision.id, 'page', 'Selected report text')
})

it('enlarges the stored image and attaches a rectangle comment', async () => {
  const { upload, select, show, sendComment } = await fixture()
  const image = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="blue"/></svg>')
  const { page, revision } = await upload('figure.svg', 'image/svg+xml', image)
  await select(page.id)
  show()
  fireEvent.click(screen.getByRole('button', { name: en['editor.imageExpand'] }))
  const dialog = await screen.findByRole('dialog', { name: page.title })
  expect(within(dialog).getByRole('img', { name: page.title }).getAttribute('src'))
    .toBe(`data:image/svg+xml;base64,${image.toString('base64')}`)
  fireEvent.click(within(dialog).getByRole('button', { name: en['confirm.cancel'] }))
  expect(screen.queryByRole('dialog', { name: page.title })).toBeNull()

  const region = screen.getByLabelText(en['file.rect'])
  vi.spyOn(region, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100))
  Object.defineProperties(region, { setPointerCapture: { value: vi.fn() }, releasePointerCapture: { value: vi.fn() } })
  const pointer = (type: string, clientX: number, clientY: number) =>
    fireEvent(region, new MouseEvent(type, { bubbles: true, clientX, clientY }))
  pointer('pointerdown', 10, 20)
  pointer('pointermove', 40, 60)
  pointer('pointerup', 40, 60)
  await sendComment('Check this region.', page.id, revision.id, 'rect', '10.0,20.0,30.0,40.0')
})

it('attaches a rectangle comment to a stored video frame', async () => {
  const { upload, select, show, sendComment } = await fixture()
  const { page, revision } = await upload('clip.mp4', 'video/mp4', Buffer.from([0, 1, 2, 3]))
  await select(page.id)
  show()
  const region = screen.getByLabelText(en['file.rect'])
  expect(region.querySelector('video')).not.toBeNull()
  vi.spyOn(region, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 100))
  Object.defineProperties(region, { setPointerCapture: { value: vi.fn() }, releasePointerCapture: { value: vi.fn() } })
  const pointer = (type: string, clientX: number, clientY: number) =>
    fireEvent(region, new MouseEvent(type, { bubbles: true, clientX, clientY }))
  pointer('pointerdown', 20, 10)
  pointer('pointermove', 120, 60)
  pointer('pointerup', 120, 60)
  await sendComment('Check this frame.', page.id, revision.id, 'rect', '10.0,10.0,50.0,50.0')
})

it('enables a time comment after metadata for the stored audio arrives', async () => {
  const { upload, select, show, sendComment } = await fixture()
  const wave = silentWave()
  const { page, revision } = await upload('recording.wav', 'audio/wav', wave)
  await select(page.id)
  const view = show()
  const audio = view.container.querySelector('audio')
  if (audio === null) throw new Error('The audio player is required')
  expect(audio.getAttribute('src')).toBe(`data:audio/wav;base64,${wave.toString('base64')}`)
  const slider = screen.getByRole<HTMLInputElement>('slider', { name: en['file.time'] })
  expect(slider.disabled).toBe(true)
  Object.defineProperty(audio, 'duration', { configurable: true, value: Number.NaN })
  fireEvent.loadedMetadata(audio)
  expect(slider.disabled).toBe(true)
  Object.defineProperty(audio, 'duration', { configurable: true, value: 1 })
  fireEvent.loadedMetadata(audio)
  expect(slider.disabled).toBe(false)
  expect(slider.max).toBe('1')
  fireEvent.change(slider, { target: { value: '0.25' } })
  await sendComment('Listen at this time.', page.id, revision.id, 'time', '0.25')
})

it('passes native workbook bytes to the spreadsheet renderer while retaining downloads', async () => {
  const { upload, select, show } = await fixture()
  const xlsx = await readFile(join(process.cwd(), 'scripts/fixtures/office-render/color-blocks.xlsx'))
  const namedByMime = await readFile(join(process.cwd(), 'packages/client/ui-sidebar-documentpreview/tests/fixtures/excel-xml/rich.xlsx'))
  const xls = await readFile(join(process.cwd(), 'apps/web/tests/fixtures/office/preview.xls'))
  const factory = vi.fn(() => null)
  const variants = [
    ['readings.xlsx', 'application/octet-stream', xlsx, 'xlsx'],
    ['measurements', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', namedByMime, 'xlsx'],
    ['legacy-workbook', 'application/vnd.ms-excel', xls, 'xls'],
  ] as const
  show(factory)
  for (const [name, mediaType, bytes, format] of variants) {
    const { page } = await upload(name, mediaType, bytes)
    factory.mockClear()
    await select(page.id)
    expect(factory).toHaveBeenLastCalledWith('document.spreadsheet', { data: Uint8Array.from(bytes), format })
    const link = screen.getByRole('link', { name: en['file.download'] })
    expect(link.getAttribute('download')).toBe(name)
    expect(link.getAttribute('href')).toBe(`data:${mediaType};base64,${bytes.toString('base64')}`)
  }
})

it('renders stored CSV and sandboxed HTML, and keeps downloads for files without a preview', async () => {
  const { upload, select, show } = await fixture()
  const csv = await upload('readings.csv', 'application/csv', Buffer.from('Label,Value\nCafé,12'))
  const html = '<!doctype html><p>Local preview</p><script>window.previewRan = true</script>'
  const document = await upload('report.html', 'text/html', Buffer.from(html))
  const bytes = Buffer.from([0, 128, 255])
  const binary = await upload('instrument.bin', 'application/octet-stream', bytes)
  const officeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  const officeBytes = await readFile(join(process.cwd(), 'scripts/fixtures/office-render/color-blocks.docx'))
  const office = await upload('report.docx', officeType, officeBytes)
  show()
  await select(csv.page.id)
  expect(screen.getByDisplayValue('Café')).toBeTruthy()
  expect(screen.getByDisplayValue('12')).toBeTruthy()
  await select(document.page.id)
  expect(screen.getByTitle(document.page.title).getAttribute('sandbox')).toBe('')
  expect(screen.getByTitle(document.page.title).getAttribute('srcdoc')).toBe(html)
  fireEvent.click(screen.getByRole('button', { name: en['file.source'] }))
  expect(screen.getByRole('textbox', { name: document.page.title })).toBeTruthy()
  await select(binary.page.id)
  expect(screen.getByText(en['file.empty'])).toBeTruthy()
  expect(screen.getByText(translate('file.size', { bytes: bytes.length }))).toBeTruthy()
  expect(screen.getByRole('link', { name: en['file.download'] }).getAttribute('href'))
    .toBe(`data:application/octet-stream;base64,${bytes.toString('base64')}`)
  await select(office.page.id)
  expect(screen.getByRole('alert').textContent).toBe('Office conversion is unavailable on this host.')
  expect(screen.getByRole('link', { name: en['file.download'] }).getAttribute('href'))
    .toBe(`data:${officeType};base64,${officeBytes.toString('base64')}`)
})

it('reports an unavailable Markdown reference and opens an authorized retained page', async () => {
  const { host, space, store, upload, select, show } = await fixture()
  const { page: target } = await host.space.createPage({ spaceId: space.id, title: 'Measurements', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Measured content' })
  const other = await host.space.createSpace('Other Space')
  const valid = contentReferenceLink({ type: 'page', spaceId: space.id, pageId: target.id })
  const unavailable = contentReferenceLink({ type: 'page', spaceId: other.id, pageId: target.id })
  const markdown = `# Evidence\n\n[Unavailable source](${unavailable})\n\n[Open measurements](${valid})`
  const { page } = await upload('evidence.md', 'text/markdown', Buffer.from(markdown))
  await select(page.id)
  show()
  expect(screen.getByRole('heading', { name: 'Evidence' })).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: 'Unavailable source' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/reference/i)
  expect(store.getSnapshot().pageId).toBe(page.id)
  fireEvent.click(screen.getByRole('link', { name: 'Open measurements' }))
  await waitFor(() => { expect(store.getSnapshot().body).toMatchObject({ kind: 'text', text: 'Measured content' }) })
  expect(store.getSnapshot().pageId).toBe(target.id)
})
