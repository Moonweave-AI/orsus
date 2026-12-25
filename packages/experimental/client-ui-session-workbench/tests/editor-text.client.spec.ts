import { describe, expect, it } from 'vitest'
import { applyEditorText, decodeFileText, toEditorText } from '../src/client/editor-text.ts'

describe('decodeFileText', () => {
  it('keeps a byte order mark, line ends and the final newline', () => {
    const text = '\uFEFFa\r\nb\n'
    expect(decodeFileText(new TextEncoder().encode(text))).toBe(text)
  })
})

describe('applyEditorText', () => {
  it.each([
    ['a\r\nb\r\n', 'a\nbx\n', 'a\r\nbx\r\n'],
    ['a\r\nb', 'a\nb\nc', 'a\r\nb\r\nc'],
    ['a\r\nb\r\n', 'a\nb', 'a\r\nb'],
    ['a\r\n\r\nb', 'a\nb', 'a\r\nb'],
    ['a\nb\r\nc\n', 'A\nb\nc\n', 'A\nb\r\nc\n'],
    ['a\rb\r', 'a\nb\nc\n', 'a\rb\rc\r'],
    ['aaaa\r\n', 'aaa\n', 'aaa\r\n'],
    ['a\n', 'a\nb\n', 'a\nb\n'],
  ])('applies an edit of %j shown as %j', (previous, edited, result) => {
    expect(applyEditorText(previous, edited)).toBe(result)
    expect(toEditorText(result)).toBe(edited)
  })

  it('returns the exact text when nothing changed', () => {
    const text = 'a\r\nb\nc\rd\r\n'
    expect(applyEditorText(text, toEditorText(text))).toBe(text)
  })
})
