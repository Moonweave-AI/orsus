// @vitest-environment jsdom
/** Mention insertion and imported references keep their durable source and presentation. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { $createParagraphNode, $createTextNode, $getRoot, $isElementNode, $isTextNode, getNearestEditorFromDOMNode } from 'lexical'
import { contentReferenceLink, type SpaceContentReference } from '@moonweaveai/orsus-space/references'
import { proseBlock } from '@moonweaveai/orsus-space/types'
import { SpaceDocumentEditor, type SpaceDocumentEditorProps } from '../src/client/SpaceDocumentEditor.tsx'
import { projectLink, projectTabKey } from '../src/client/project.ts'
import { en } from '../src/client/locales.ts'
import type { SpaceBlock } from '../src/client/store.ts'

afterEach(cleanup)
type Change = { text: string; blocks: readonly SpaceBlock[] }
function props(blocks: readonly SpaceBlock[], changes: Change[]): SpaceDocumentEditorProps {
  return { pageId: 'destination', revisionId: 'revision', text: '', blocks, locked: false, draft: undefined,
    colors: [], t: key => en[key], onColor: () => {}, onComment: () => {}, onRetry: () => {}, onDiscard: async () => {},
    renderEmbed: (block, onChange) => block.type === 'linkedContent'
      ? <button type="button" onClick={() => { onChange({ ...block, display: 'card', width: 'third' }) }}>{block.label}</button>
      : null,
    onChange: (text, next) => { changes.push({ text, blocks: next }) } }
}
function editor() {
  const value = getNearestEditorFromDOMNode(screen.getByRole('textbox', { name: en['body.placeholder'] }))
  if (value === null) throw new Error('Document editor missing')
  return value
}
async function appendText(): Promise<void> {
  await act(async () => {
    editor().update(() => { $getRoot().append($createParagraphNode().append($createTextNode('After reference'))) }, { discrete: true })
  })
}

describe('existing standalone internal links', () => {
  const urls = [
    contentReferenceLink({ type: 'page', spaceId: 'space', pageId: 'page', revisionId: 'fixed', anchor: { unit: 'block', blockId: 'selection' } }),
    contentReferenceLink({ type: 'project', spaceId: 'space', mountId: 'project', path: 'src', kind: 'directory' }),
    contentReferenceLink({ type: 'project', spaceId: 'space', mountId: 'project', path: 'src/main.ts', kind: 'file' }),
    contentReferenceLink({ type: 'session', sessionId: 'agent-or-task-session', seq: 12 }),
    projectLink('space', 'project', 'src/main.ts', 'file'),
  ]
  it.each(urls)('renders a stored reference with its existing block id and saves its chosen display: %s', async (url) => {
    const target = url.startsWith('#orsus-project=') ? contentReferenceLink({ type: 'project', spaceId: 'space', mountId: 'project', path: 'src/main.ts', kind: 'file' }) : url
    const changes: Change[] = []
    const mounted = render(<SpaceDocumentEditor {...props([{ id: 'existing', type: 'paragraph', text: `[@Source](${url})` }], changes)} />)
    expect(changes).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Source' }))
    await waitFor(() => { expect(changes.at(-1)?.blocks).toEqual([{ id: 'existing', type: 'linkedContent', url: target, label: 'Source', display: 'card', width: 'third' }]) })
    const saved = changes.at(-1)!.blocks
    expect(saved.map(block => proseBlock.parse(block))).toEqual(saved)
    mounted.unmount()
    const reloaded: Change[] = []
    render(<SpaceDocumentEditor {...props(saved, reloaded)} />)
    expect(screen.getByRole('button', { name: 'Source' })).toBeTruthy()
    await appendText()
    expect(reloaded.at(-1)?.blocks[0]).toEqual(saved[0])
  })

  it('upgrades imported Markdown and keeps mixed prose and external links editable', async () => {
    const url = urls[0]!
    const changes: Change[] = []
    render(<SpaceDocumentEditor {...props([], changes)} text={`[@Source](${url})\n\nBefore [Source](${url}) after\n\n[External](https://example.com)`} />)
    expect(screen.getByRole('button', { name: 'Source' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Source' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'External' })).toBeTruthy()
    await appendText()
    expect(changes.at(-1)?.blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'linkedContent', url, display: 'reference' }),
      expect.objectContaining({ type: 'paragraph', text: `Before [Source](${url}) after` }),
    ]))
  })

  it.each([{ path: '', kind: 'directory' }, { path: 'src/main.ts', kind: 'file' }] as const)(
    'retains the legacy project target for an omitted kind at "$path"', async ({ path, kind }) => {
      const url = projectLink('space', 'project', path), changes: Change[] = []
      render(<SpaceDocumentEditor {...props([{ id: 'legacy', type: 'paragraph', text: `[@Source](${url})` }], changes)} />)
      fireEvent.click(screen.getByRole('button', { name: 'Source' }))
      await waitFor(() => { expect(changes.at(-1)?.blocks[0]).toEqual({ id: 'legacy', type: 'linkedContent',
        url: contentReferenceLink({ type: 'project', spaceId: 'space', mountId: 'project', path, kind }),
        label: 'Source', display: 'card', width: 'third' }) })
      expect(proseBlock.parse(changes.at(-1)!.blocks[0])).toEqual(changes.at(-1)!.blocks[0])
    })

  it('retains inline Markdown when nested content only accepts text', async () => {
    const url = urls[0]!, changes: Change[] = []
    render(<SpaceDocumentEditor {...props([{ id: 'existing', type: 'paragraph', text: `[@Source](${url})` }], changes)} textOnly />)
    expect(screen.getByRole('link', { name: '@Source' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Source' })).toBeNull()
    await appendText()
    expect(changes.at(-1)?.blocks[0]).toEqual({ id: 'existing', type: 'paragraph', text: `[@Source](${url})` })
  })
})

it.each(['direct', 'project-browser', 'content-browser', 'text-only'] as const)(
  'inserts a selected @ reference through %s between retained prose and persists it after remount', async (mode) => {
    const content = contentReferenceLink({ type: 'page', spaceId: 'space', pageId: 'source' })
    const url = mode === 'content-browser' ? content : projectLink('space', 'project', '', 'directory'), changes: Change[] = []
    const target = mode === 'content-browser' ? content : contentReferenceLink({ type: 'project', spaceId: 'space', mountId: 'project', path: '', kind: 'directory' })
    const rangeRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
    // jsdom has no range geometry; mention selection still uses the mounted Lexical editor and native range.
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect(0, 0, 120, 20) })
    try {
      const mounted = render(<SpaceDocumentEditor {...props([{ id: 'prose', type: 'paragraph', text: 'Before @Source after' }], changes)}
        projectReferences={[{ label: 'Source', url }]} textOnly={mode === 'text-only'}
        {...(mode !== 'project-browser' ? {} : {
          onBrowseProject: async () => {},
          projectDirectories: { [projectTabKey('project', '')]: { entries: [], truncated: false, loading: false, error: null, expanded: true } },
        })}
        {...(mode !== 'content-browser' ? {} : {
          loadContentReferences: async (_query: string, parent?: SpaceContentReference) => ({ candidates: parent === undefined ? [{ label: 'Source', url, kind: 'page' as const }] : [], truncated: false }),
        })} />)
      await act(async () => {
        editor().focus()
        editor().update(() => {
          const paragraph = $getRoot().getFirstChildOrThrow()
          if (!$isElementNode(paragraph)) throw new Error('Paragraph missing')
          const text = paragraph.getFirstChildOrThrow()
          if (!$isTextNode(text)) throw new Error('Text missing')
          text.select(14, 14)
        }, { discrete: true })
      })
      fireEvent.click(await screen.findByRole('option', { name: 'Source' }))
      if (mode === 'project-browser') fireEvent.click(await screen.findByRole('menuitem', { name: en['project.mentionSelectFolder'] }))
      if (mode === 'content-browser') fireEvent.click(await screen.findByRole('menuitem', { name: en['reference.choose'] }))
      await waitFor(() => { expect(changes).not.toHaveLength(0) })
      const saved = changes.at(-1)!.blocks
      if (mode === 'text-only') expect(saved).toEqual([{ id: 'prose', type: 'paragraph', text: `Before [@Source](${url})  after` }])
      else {
        expect(saved).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: 'prose', type: 'paragraph', text: 'Before ' }),
          expect.objectContaining({ type: 'linkedContent', url: target, label: 'Source', display: 'reference', width: 'full' }),
          expect.objectContaining({ type: 'paragraph', text: ' after' }),
        ]))
        expect(new Set(saved.map(block => block.id)).size).toBe(saved.length)
        expect(saved.map(block => proseBlock.parse(block))).toEqual(saved)
        expect(saved.some(block => 'text' in block && block.text.includes('@Source'))).toBe(false)
      }
      mounted.unmount()
      render(<SpaceDocumentEditor {...props(saved, [])} textOnly={mode === 'text-only'} />)
      expect(screen.getByRole(mode === 'text-only' ? 'link' : 'button', { name: mode === 'text-only' ? '@Source' : 'Source' })).toBeTruthy()
    } finally {
      cleanup()
      if (rangeRect === undefined) Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
      else Object.defineProperty(Range.prototype, 'getBoundingClientRect', rangeRect)
    }
  })

it('reports a failed mention lookup, retries it, and opens stored references through their owners', async () => {
  const url = contentReferenceLink({ type: 'page', spaceId: 'space', pageId: 'source' })
  const project = projectLink('space', 'project', 'src/main.ts', 'file')
  const rangeRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect(0, 0, 120, 20) })
  try {
    let offline = true
    const opened: unknown[] = []
    render(<SpaceDocumentEditor {...props([{ id: 'prose', type: 'paragraph', text: `Before [file](${project}) [page](${url}) @Source` }], [])}
      textOnly
      loadContentReferences={async () => {
        if (offline) throw new Error('Reference index offline')
        return { candidates: [{ label: 'Source', url, kind: 'session' as const, description: 'Retained run' }], truncated: false }
      }}
      onOpenProject={(reference) => { opened.push(reference.path) }}
      onOpenReference={async (target) => { opened.push(target); throw new Error('The reference moved') }} />)
    fireEvent.click(screen.getByRole('link', { name: 'file' }))
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'page' })) })
    expect(opened).toEqual(['src/main.ts', url])
    expect(screen.getByRole('alert').textContent).toContain(en['space.actionError'])
    await act(async () => {
      editor().focus()
      editor().update(() => {
        const paragraph = $getRoot().getFirstChildOrThrow()
        if (!$isElementNode(paragraph)) throw new Error('Paragraph missing')
        const text = paragraph.getLastChildOrThrow()
        if (!$isTextNode(text)) throw new Error('Text missing')
        text.select(text.getTextContentSize(), text.getTextContentSize())
      }, { discrete: true })
    })
    const retry = await screen.findByRole('button', { name: en['editor.retry'] })
    expect(screen.getByRole('alert').textContent).toContain(en['space.actionError'])
    offline = false
    await act(async () => { fireEvent.click(retry) })
    const option = await screen.findByRole('option', { name: /Source/ })
    expect(option.textContent).toContain('Retained run')
    fireEvent.mouseEnter(option)
    expect(option.getAttribute('aria-selected')).toBe('true')
  } finally {
    cleanup()
    if (rangeRect === undefined) Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
    else Object.defineProperty(Range.prototype, 'getBoundingClientRect', rangeRect)
  }
})

it('ignores input-method keys in the project browser, then inserts on Enter and leaves on Escape', async () => {
  const url = projectLink('space', 'project', '', 'directory'), changes: Change[] = []
  const rangeRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect(0, 0, 120, 20) })
  try {
    render(<SpaceDocumentEditor {...props([{ id: 'prose', type: 'paragraph', text: 'Before @Source' }], changes)}
      projectReferences={[{ label: 'Source', url }]} onBrowseProject={async () => {}}
      projectDirectories={{ [projectTabKey('project', '')]: {
        entries: [{ name: 'main.ts', relativePath: 'main.ts', kind: 'file', byteSize: 1, mediaType: null }],
        truncated: false, loading: false, error: null, expanded: true } }} />)
    const openBrowser = async (): Promise<HTMLElement> => {
      await act(async () => {
        editor().focus()
        editor().update(() => {
          const paragraph = $getRoot().getFirstChildOrThrow()
          if (!$isElementNode(paragraph)) throw new Error('Paragraph missing')
          const text = paragraph.getLastChildOrThrow()
          if (!$isTextNode(text)) throw new Error('Text missing')
          text.select(text.getTextContentSize(), text.getTextContentSize())
        }, { discrete: true })
      })
      fireEvent.click(await screen.findByRole('option', { name: 'Source' }))
      return screen.findByRole('textbox', { name: en['project.mentionSearch'] })
    }
    const search = await openBrowser()
    act(() => { search.focus() })
    await act(async () => {
      for (const key of ['Escape', 'Enter']) {
        fireEvent.keyDown(search, { key, isComposing: true })
        fireEvent.keyDown(search, { key, keyCode: 229 })
      }
    })
    expect(screen.getByRole('textbox', { name: en['project.mentionSearch'] })).toBe(search)
    expect(changes).toEqual([])
    await act(async () => { fireEvent.keyDown(search, { key: 'Enter' }) })
    await waitFor(() => {
      expect(changes.at(-1)?.blocks).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'linkedContent', label: 'main.ts' })]))
    })
    cleanup()
    changes.length = 0
    render(<SpaceDocumentEditor {...props([{ id: 'prose', type: 'paragraph', text: 'Before @Source' }], changes)}
      projectReferences={[{ label: 'Source', url }]} onBrowseProject={async () => {}} />)
    const reopened = await openBrowser()
    act(() => { reopened.focus() })
    await act(async () => { fireEvent.keyDown(reopened, { key: 'Escape' }) })
    expect(screen.queryByRole('textbox', { name: en['project.mentionSearch'] })).toBeNull()
    expect(changes).toEqual([])
  } finally {
    cleanup()
    if (rangeRect === undefined) Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
    else Object.defineProperty(Range.prototype, 'getBoundingClientRect', rangeRect)
  }
})
