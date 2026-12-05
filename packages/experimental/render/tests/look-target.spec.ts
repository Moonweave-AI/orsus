/** The `look` target grammar classifies every supported kind and refuses everything else before any service runs. */

import { describe, expect, it } from 'vitest'
import { RenderError, displayLookTarget, parseLookTarget } from '../src/index.ts'

function failure(target: string): RenderError {
  try {
    parseLookTarget(target)
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(RenderError)
    return error as RenderError
  }
  throw new Error(`"${target}" was accepted`)
}

describe('parseLookTarget', () => {
  it('classifies image, SVG, and HTML files by extension, ignoring case', () => {
    expect(parseLookTarget('out/chart.PNG')).toEqual({ kind: 'file', path: 'out/chart.PNG', format: 'raster' })
    expect(parseLookTarget('a.jpeg')).toEqual({ kind: 'file', path: 'a.jpeg', format: 'raster' })
    expect(parseLookTarget('a.webp').kind).toBe('file')
    expect(parseLookTarget('a.gif').kind).toBe('file')
    expect(parseLookTarget('a.svg')).toEqual({ kind: 'file', path: 'a.svg', format: 'svg' })
    expect(parseLookTarget('site/index.html')).toEqual({ kind: 'file', path: 'site/index.html', format: 'html' })
    expect(parseLookTarget('site/index.htm')).toEqual({ kind: 'file', path: 'site/index.htm', format: 'html' })
  })

  it('takes page 1 of a PDF unless the path names a page', () => {
    expect(parseLookTarget('paper.pdf')).toEqual({ kind: 'pdf-page', path: 'paper.pdf', page: 1 })
    expect(parseLookTarget('docs/paper.pdf#page=12')).toEqual({ kind: 'pdf-page', path: 'docs/paper.pdf', page: 12 })
  })

  it('classifies a render result with an optional page', () => {
    expect(parseLookTarget('render:mermaid-0123456789ab')).toEqual({ kind: 'render', stem: 'mermaid-0123456789ab', page: undefined })
    expect(parseLookTarget('render:paper#page=3')).toEqual({ kind: 'render', stem: 'paper', page: 3 })
  })

  it('classifies a window handle on its last #', () => {
    expect(parseLookTarget('window:app#1#42')).toEqual({ kind: 'window', appHandle: 'app#1', windowId: 42 })
  })

  it('classifies http and https URLs and refuses embedded credentials', () => {
    const parsed = parseLookTarget(' https://example.test/a?token=1#top ')
    expect(parsed.kind).toBe('url')
    expect(parsed.kind === 'url' ? parsed.url.href : '').toBe('https://example.test/a?token=1#top')
    expect(parseLookTarget('HTTP://example.test').kind).toBe('url')
    expect(failure('https://user:secret@example.test/').code).toBe('LOOK_TARGET_INVALID')
    expect(failure('https://user@example.test/').code).toBe('LOOK_TARGET_INVALID')
    expect(failure('https://').code).toBe('LOOK_TARGET_INVALID')
  })

  it('refuses malformed targets with LOOK_TARGET_INVALID', () => {
    for (const target of ['', '   ', 'a\0.png', 'window:', 'window:app', 'window:app#0', 'window:app#x', `window:app#${'9'.repeat(20)}`,
      'render:', 'render:../x', 'render:a/b', 'render:x#page=0', 'render:x#page=abc', 'paper.pdf#page=0', `paper.pdf#page=${'9'.repeat(20)}`,
      'a.png#page=2', 'file:///etc/passwd', 'ftp://host/a.png', 'data:image/png;base64,AA', 'javascript:alert(1)']) {
      expect(failure(target).code, target).toBe('LOOK_TARGET_INVALID')
    }
  })

  it('refuses a path that is not an image, SVG, HTML, or PDF', () => {
    for (const target of ['notes.txt', 'archive', '.png', 'dir.png/readme', 'a.tar.gz']) {
      expect(failure(target).code, target).toBe('LOOK_UNSUPPORTED_TYPE')
    }
    expect(failure('notes.txt').message).toContain('"notes.txt"')
  })

  it('treats a Windows drive letter as a path that confinement refuses later', () => {
    expect(parseLookTarget('C:\\Users\\x\\a.png')).toEqual({ kind: 'file', path: 'C:\\Users\\x\\a.png', format: 'raster' })
  })
})

describe('displayLookTarget', () => {
  it('drops the query and fragment of a URL, which can carry tokens, and keeps every other target as written', () => {
    const url = 'https://example.test/a/b?token=secret#frag'
    expect(displayLookTarget(parseLookTarget(url), url)).toBe('https://example.test/a/b')
    expect(displayLookTarget(parseLookTarget(' out/a.png '), ' out/a.png ')).toBe('out/a.png')
  })
})
