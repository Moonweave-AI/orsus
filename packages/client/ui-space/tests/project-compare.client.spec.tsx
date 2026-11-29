// @vitest-environment jsdom
/** Line diff and the Files workbench compare dialog. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectCompare } from '../src/client/ProjectCompare.tsx'
import { DIFF_MAX_LINES, diffLines } from '../src/client/project-diff.ts'
import type { ProjectTab } from '../src/client/project.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

afterEach(cleanup)

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])

function tab(relativePath: string, text: string, extra: Partial<ProjectTab> = {}): ProjectTab {
  return { mountId: 'mount', relativePath, body: { kind: 'text', text, mediaType: 'text/plain' }, digest: 'a'.repeat(64), writable: true,
    reset: 0, editVersion: 0, draft: null, saving: false, error: null, ...extra }
}

describe('diffLines', () => {
  it('marks removed, added, and unchanged lines in order', () => {
    expect(diffLines('a\nb\nc', 'a\nc\nd')).toEqual([
      { kind: 'same', text: 'a' }, { kind: 'removed', text: 'b' }, { kind: 'same', text: 'c' }, { kind: 'added', text: 'd' },
    ])
    expect(diffLines('', 'x')).toEqual([{ kind: 'added', text: 'x' }])
    expect(diffLines('x', '')).toEqual([{ kind: 'removed', text: 'x' }])
    expect(diffLines('', '')).toEqual([])
    expect(diffLines('a\nb', 'b\na')?.filter(line => line.kind !== 'same')).toHaveLength(2)
  })

  it('refuses a side above the line limit', () => {
    expect(diffLines('x\n'.repeat(DIFF_MAX_LINES), '')).toBeNull()
    expect(diffLines('', 'x\n'.repeat(DIFF_MAX_LINES))).toBeNull()
  })
})

describe('ProjectCompare', () => {
  it('compares the draft with the saved version', () => {
    const onClose = vi.fn()
    const file = tab('a.txt', 'one\ntwo', { draft: 'one\nthree' })
    render(<ProjectCompare tab={file} others={{ a: file }} t={t} onClose={onClose} />)
    const diff = screen.getByLabelText(t('files.compare.diff'))
    expect(within(diff).getByText('two')).toBeTruthy()
    expect(within(diff).getByText('three')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t('files.compare.close') }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('compares against another open text file and skips files without text', () => {
    const file = tab('a.txt', 'same')
    const other = tab('b.txt', 'other')
    const binary: ProjectTab = { ...tab('c.png', ''), body: { kind: 'bytes', data: new Uint8Array(), mediaType: 'image/png' } as ProjectTab['body'] }
    render(<ProjectCompare tab={file} others={{ a: file, b: other, c: binary }} t={t} onClose={() => {}} />)
    const select = screen.getByLabelText(t('files.compare.against')) as HTMLSelectElement
    expect([...select.options].map(option => option.textContent)).toEqual(['b.txt'])
    expect(screen.getByText('other')).toBeTruthy()
    fireEvent.change(select, { target: { value: 'b' } })
  })

  it('says when there is nothing to compare or the texts match, and when they are too large', () => {
    const file = tab('a.txt', 'same')
    const { rerender } = render(<ProjectCompare tab={file} others={{ a: file }} t={t} onClose={() => {}} />)
    expect(screen.getByRole('status').textContent).toBe(t('files.compare.same'))
    expect([...(screen.getByLabelText(t('files.compare.against')) as HTMLSelectElement).options].map(option => option.textContent))
      .toEqual([t('files.compare.saved')])
    const big = tab('big.txt', 'x\n'.repeat(DIFF_MAX_LINES))
    rerender(<ProjectCompare tab={big} others={{ big }} t={t} onClose={() => {}} />)
    expect(screen.getByRole('alert').textContent).toBe(t('files.compare.tooLarge'))
  })
})
