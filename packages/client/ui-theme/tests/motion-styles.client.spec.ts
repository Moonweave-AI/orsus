/** A lasting animation runs on the compositor: it moves or fades, and never repaints on every frame. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { packageStylesheets } from './stylesheet-scan.ts'

const COMPOSITED = new Set(['transform', 'translate', 'rotate', 'scale', 'opacity', 'animation-timing-function'])

/** Lasting animations that may repaint, with why each is cheap. */
const REPAINTS: Readonly<Record<string, string>> = {
  'terminal-cursor-blink': 'Swaps the colors of one terminal cell in steps, two paints a second.',
}

/** Properties each `@keyframes` block of a stylesheet changes. */
function keyframes(css: string): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>()
  for (const match of css.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
    const [head, name = ''] = match
    let end = match.index + head.length
    for (let depth = 1; depth > 0 && end < css.length; end += 1) depth += css[end] === '{' ? 1 : css[end] === '}' ? -1 : 0
    const body = css.slice(match.index + head.length, end - 1)
    found.set(name, new Set([...body.matchAll(/(?<=[{;])\s*([\w-]+)\s*:/g)].map(([, property = '']) => property)))
  }
  return found
}

/**
 * Animations of a stylesheet that can repeat without end, with the repainting properties each changes.
 * A stylesheet with any endless animation counts every `animation-name` it sets.
 */
function repainting(css: string): string[] {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
  const frames = keyframes(bare)
  const endless = [...bare.matchAll(/animation(?:-iteration-count)?\s*:\s*([^;}]*\binfinite\b[^;}]*)/g)]
  if (endless.length === 0) return []
  const used = [
    ...endless.flatMap(([, value = '']) => value.split(/[\s,]+/)),
    ...[...bare.matchAll(/animation-name\s*:\s*([\w-]+)/g)].map(([, name = '']) => name),
  ]
  return [...new Set(used)].filter(name => [...frames.get(name) ?? []].some(property => !COMPOSITED.has(property)))
}

describe('lasting animations', () => {
  it('reports an endless animation that changes anything but transform and opacity', () => {
    expect(repainting('.a { animation: glow 1s linear infinite } @keyframes glow { to { box-shadow: none } }')).toEqual(['glow'])
    expect(repainting('.a { animation-name: sheen; animation-iteration-count: infinite } @keyframes sheen { from { background-position: 0 } }')).toEqual(['sheen'])
    expect(repainting('.a { animation: turn 1s infinite } @keyframes turn { 50% { transform: rotate(1turn); opacity: .5 } }')).toEqual([])
    expect(repainting('.a { animation: glow 1s 2 } @keyframes glow { to { box-shadow: none } }')).toEqual([])
  })

  it('finds none in any package stylesheet outside the listed ones', () => {
    const found = packageStylesheets().filter(path => path.includes('/src/'))
      .flatMap(path => repainting(readFileSync(path, 'utf8')))
    expect([...new Set(found)].sort()).toEqual(Object.keys(REPAINTS).sort())
  })

  it('stops the skeleton sheen while the block is hidden or motion is reduced', () => {
    const css = readFileSync(packageStylesheets().find(path => path.endsWith('/ds/Skeleton.module.css')) as string, 'utf8')
    expect(css).toMatch(/\.pending::after \{ animation: none; \}/)
    expect(css.slice(css.indexOf('prefers-reduced-motion'))).toMatch(/\.block::after \{ display: none; \}/)
  })
})
