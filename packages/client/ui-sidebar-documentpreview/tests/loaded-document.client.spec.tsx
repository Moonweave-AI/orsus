// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { allowAllAccess, makeTranslate, workspaceSnapshot } from '@moonweaveai/orsus-client-test-runtime'
import type { FactoryComponentPropsOf, GlobalStandardProps } from '@moonweaveai/orsus-client-ui-slots'
import { LoadedDocument } from '../src/client/LoadedDocument.tsx'
import { en as code } from '../src/client/code/locales.ts'
import { en as html } from '../src/client/html/locales.ts'
import type {} from '../src/client/index.ts'
import { en as markdown } from '../src/client/markdown/locales.ts'
import { en as pdf } from '../src/client/pdf/locales.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const workspaces = workspaceSnapshot()
const emptyFactoryComponent = () => null
const useFactorySlot: FactoryComponentPropsOf<'document.loaded'>['useFactorySlot'] = () => emptyFactoryComponent
const standard: GlobalStandardProps = {
  ...allowAllAccess,
  usePanelInfo: select => select({ activePanelId: null }),
  useSessions: select => select({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }),
  useSessionStatus: select => select(new Map()),
  useSessionRetainInfo: () => { throw new Error('A mounted document preview does not retain a Session') },
  useResource: () => ({ status: 'none', value: undefined, failure: undefined }),
  useWorkspaces: select => select(workspaces),
}

function mount(path: string, file: FactoryComponentPropsOf<'document.loaded'>['file']) {
  return render(<LoadedDocument {...standard} path={path} file={file} signal={new AbortController().signal}
    t={makeTranslate(en)} code={makeTranslate(code)} html={makeTranslate(html)}
    markdown={makeTranslate(markdown)} pdf={makeTranslate(pdf)}
    useFactorySlot={useFactorySlot} renderFactorySlot={() => null} />)
}

it('zooms mounted Markdown and returns from source to the selected preview zoom', () => {
  mount('docs/readme.md', { kind: 'text', mediaType: 'text/markdown', text: '# Mounted Markdown' })
  expect(screen.getByRole('heading', { name: 'Mounted Markdown' })).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  expect(screen.getByText('120%')).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: 'Source' }))
  expect(screen.queryByRole('heading', { name: 'Mounted Markdown' })).toBeNull()
  expect(screen.getByText('# Mounted Markdown')).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
  expect(screen.getByRole('heading', { name: 'Mounted Markdown' })).toBeDefined()
  expect(screen.getByText('120%')).toBeDefined()
})

it('shows authorized HTML in a sandbox and switches to its literal source', () => {
  const source = '<h1>Mounted HTML</h1><script>throw new Error("opaque")</script>'
  const { container } = mount('index.html', { kind: 'text', mediaType: 'text/html', text: source })
  expect(container.querySelector('iframe')?.getAttribute('sandbox')).toBe('')
  fireEvent.click(screen.getByRole('button', { name: 'Source' }))
  expect(container.querySelector('iframe')).toBeNull()
  expect(screen.getByText(source)).toBeDefined()
})

it('settles a failed Office conversion with one message and keeps the original download', () => {
  const data = 'd29yZA=='
  mount('docs/notes.docx', {
    kind: 'bytes',
    mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    data,
    previewError: 'Engine diagnostic',
  })
  expect(screen.getByRole('alert').textContent).toBe(`${en.noPreviewTitle}${en.previewConversionFailed}`)
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByText('Engine diagnostic')).toBeNull()
  const download = screen.getByRole('link', { name: en.downloadOriginal })
  expect(download.getAttribute('download')).toBe('notes.docx')
  expect(download.getAttribute('href')).toBe(`data:application/octet-stream;base64,${data}`)
})
