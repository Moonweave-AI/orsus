// @vitest-environment jsdom
/** Document editor rendering when the stylesheet exposes no class names. */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SpaceDocumentEditor } from '../src/client/SpaceDocumentEditor.tsx'
import type { SpaceBlock } from '../src/client/store.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

vi.mock('../src/client/SpaceDocumentEditor.module.css', () => ({ default: {} }))

const t = (key: SpaceKey): string => en[key]
beforeEach(() => {
  Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 50, 10)
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('unstyled editor', () => {
  it('renders every block kind without class names', () => {
    const blocks: SpaceBlock[] = [
      { id: 'a', type: 'paragraph', text: 'plain $x$ and $$y$$' },
      { id: 'h', type: 'heading', level: 2, text: 'Title' },
      { id: 'q', type: 'quote', text: 'quoted' },
      { id: 'c', type: 'code', language: 'typescript', text: 'const a = "x" // note' },
      { id: 'u', type: 'list', ordered: false, text: 'Parent' },
      { id: 'n', type: 'list', ordered: false, text: 'Child', indent: 1 },
      { id: 'o', type: 'list', ordered: true, text: 'One' },
      { id: 'x', type: 'todo', checked: true, text: 'Done' },
      { id: 'y', type: 'todo', checked: false, text: 'Open' },
      { id: 'e', type: 'equation', text: 'x^2' },
      { id: 'd', type: 'divider' },
    ]
    render(<SpaceDocumentEditor pageId="document" revisionId="revision" text="" blocks={blocks} locked={false} colors={[]}
      draft={undefined} t={t} onCreatePage={async () => 'created'} onColor={() => {}}
      renderEmbed={() => <span>embed</span>} onChange={() => {}} onRetry={() => {}} onDiscard={async () => {}} onComment={() => {}} />)
    expect(screen.getByRole('textbox', { name: en['body.placeholder'] }).textContent).toContain('Title')
  })
})
