/** A `var()` without a fallback computes to nothing when its token has no definition, so every such token must have one. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { packageFiles } from './stylesheet-scan.ts'

/** The Desktop preload publishes the Windows caption height on the document element. */
const desktopPreload = fileURLToPath(new URL('../../../../apps/desktop/src/preload-windows.ts', import.meta.url))

function undefinedTokens(sources: readonly { file: string; text: string }[]): string[] {
  // A declaration, an object key or a property write defines a token; `var(--name, fallback)` only reads it.
  const defined = new Set(sources.flatMap(({ text }) =>
    [...text.matchAll(/(?<!var\(\s*)(--dsw-[\w-]+)['"`]?\s*\]?\s*[:,]/gu)].map(([, token = '']) => token)))
  return sources.flatMap(({ file, text }) => [...text.matchAll(/var\(\s*(--dsw-[\w-]+)\s*\)/gu)]
    .map(([, token = '']) => token).filter(token => !defined.has(token)).map(token => `${file}: ${token}`)).sort()
}

describe('theme token definitions', () => {
  it('reports a token that is only read', () => {
    expect(undefinedTokens([
      { file: 'a.css', text: '.a { color: var(--dsw-missing); background: var(--dsw-missing, red); border-color: var(--dsw-known); }' },
      { file: 'b.css', text: ':root { --dsw-known: red; }' },
    ])).toEqual(['a.css: --dsw-missing'])
  })

  it('defines every token the client packages read without a fallback', () => {
    const shipped = packageFiles(name => /\.(?:css|tsx?)$/u.test(name)).filter(file => file.includes('/src/'))
    const sources = [...shipped, desktopPreload].map(file => ({ file, text: readFileSync(file, 'utf8') }))
      .filter(source => source.text.includes('--dsw-'))
    expect(undefinedTokens(sources)).toEqual([])
  })
})
