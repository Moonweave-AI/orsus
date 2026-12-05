/** TeX archive reading: tar header fields, include limits, and malformed structure. */

import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { LiteratureError } from '../src/literature/errors.ts'
import { mainSource, parseTex, readArchive } from '../src/literature/tex.ts'

const LIMITS = { maxBytes: 1_000_000, maxEntries: 50 }
const DOC = '\\begin{document}text\\end{document}'

interface Entry {
  readonly name: string
  readonly content?: string
  readonly size?: string
  readonly type?: string
  readonly prefix?: string
}

function tar(entries: readonly Entry[]): Uint8Array {
  const encoder = new TextEncoder()
  const blocks: number[] = []
  for (const entry of entries) {
    const body = encoder.encode(entry.content ?? '')
    const header = new Uint8Array(512)
    header.set(encoder.encode(entry.name), 0)
    header.set(encoder.encode(entry.size ?? `${body.length.toString(8).padStart(11, '0')}\0`), 124)
    header.set(encoder.encode(entry.type ?? '0'), 156)
    header.set(encoder.encode('ustar\0'), 257)
    header.set(encoder.encode(entry.prefix ?? ''), 345)
    const padded = new Uint8Array(Math.ceil(body.length / 512) * 512)
    padded.set(body)
    blocks.push(...header, ...padded)
  }
  const bytes = Uint8Array.from([...blocks, ...new Uint8Array(1024)])
  return gzipSync(bytes)
}

function failure(run: () => unknown): LiteratureError {
  try {
    run()
  } catch (error: unknown) {
    if (error instanceof LiteratureError) return error
    throw error
  }
  throw new Error('expected a LiteratureError')
}

describe('tar entries', () => {
  it('joins the ustar prefix, keeps only regular TeX files, and accepts an empty size field', () => {
    const files = readArchive(tar([
      { name: 'paper.tex', prefix: 'src', content: DOC },
      { name: 'old.tex', type: '\0', content: 'old' },
      { name: 'figure.png', content: 'png' },
      { name: 'dir.tex', type: '5' },
      { name: 'empty.tex', size: '' },
    ]), LIMITS)
    expect([...files.keys()].sort()).toEqual(['empty.tex', 'old.tex', 'src/paper.tex'])
    expect(files.get('empty.tex')).toBe('')
  })

  it('refuses a malformed size field', () => {
    const error = failure(() => readArchive(tar([{ name: 'a.tex', size: 'zzzz' }]), LIMITS))
    expect(error.code).toBe('LITERATURE_ARCHIVE_INVALID')
    expect(error.message).toMatch(/malformed entry size/u)
  })

  it('refuses a negative size field', () => {
    expect(failure(() => readArchive(tar([{ name: 'a.tex', size: '-1' }]), LIMITS)).message).toMatch(/malformed entry size/u)
  })

  it('refuses an entry whose body is cut off', () => {
    expect(failure(() => readArchive(tar([{ name: 'a.tex', content: DOC, size: '77777777777\0' }]), LIMITS)).message).toMatch(/truncated/u)
  })
})

describe('main source', () => {
  it('picks the longest file holding a document and refuses when none does', () => {
    const files = new Map([['short.tex', DOC], ['long.tex', `${DOC} with more text`], ['macros.tex', 'no root']])
    expect(mainSource(files)).toContain('with more text')
    expect(failure(() => mainSource(new Map([['macros.tex', 'no root']]))).message).toMatch(/no TeX document/u)
  })

  it('inlines a file named with its extension', () => {
    const files = new Map([['main.tex', '\\begin{document}\\input{part.tex}'], ['part.tex', 'inner']])
    expect(mainSource(files)).toContain('inner')
  })

  it('stops inlining a self-including file at depth five', () => {
    const files = new Map([['main.tex', '\\begin{document}\\input{loop}'], ['loop.tex', 'x\\input{loop}']])
    expect(mainSource(files).match(/x/gu)).toHaveLength(5)
  })
})

describe('TeX structure', () => {
  it('skips floats without a usable caption and counts only captioned ones', () => {
    const paper = parseTex([
      '\\begin{document}',
      '\\begin{figure}no caption\\end{figure}',
      '\\begin{figure}\\caption oops\\end{figure}',
      '\\begin{figure}\\caption{unclosed \\end{figure}',
      '\\begin{table}\\caption{Real caption}\\end{table}',
      '\\end{document}',
    ].join('\n'))
    expect(paper.floats).toEqual([{ label: 'Table 1', caption: 'Real caption' }])
  })

  it('reads display math in both bracket and dollar forms and skips unclosed section titles', () => {
    const paper = parseTex('\\begin{document}\\section{Open\n\\[ a = b \\] and $$ c = d $$ and \\[ \\] ok')
    expect(paper.equations).toEqual(['a = b', 'c = d'])
    expect(paper.sections.some(section => section.title === 'Open')).toBe(false)
  })

  it('matches nested braces inside a caption', () => {
    const paper = parseTex('\\begin{document}\\begin{table}\\caption{Cost of {nested} blocks}\\end{table}\\end{document}')
    expect(paper.floats[0]?.caption).toBe('Cost of {nested} blocks')
  })

  it('treats an escaped brace as text when matching braces', () => {
    const paper = parseTex('\\begin{document}\\begin{table}\\caption{Cost \\} cheap}\\end{table}\\end{document}')
    expect(paper.floats[0]?.caption).toContain('cheap')
  })
})
