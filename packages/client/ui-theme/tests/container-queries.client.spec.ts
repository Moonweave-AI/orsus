/** A container query matches an ancestor container, so a rule inside `@container name` never reaches the element that is `name`. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { packageStylesheets } from './stylesheet-scan.ts'

/** Every declaration block with the selectors and at-rules around it, outermost first. */
function blocks(css: string): { path: string[]; body: string }[] {
  const found: { path: string[]; body: string }[] = []
  const path: string[] = []
  let text = ''
  for (const char of css.replaceAll(/\/\*[\s\S]*?\*\//gu, '')) {
    if (char === '{') { path.push(text.trim()); text = '' }
    else if (char === '}') { found.push({ path: [...path], body: text }); path.pop(); text = '' }
    else text = char === ';' && path.length === 0 ? '' : text + char
  }
  return found
}

/** The element a selector styles, without its pseudo-classes and attributes. */
const subject = (selector: string): string =>
  selector.trim().replaceAll(/:(?:global|local)\(([^()]*)\)/gu, '$1').replaceAll(/:[\w-]+\((?:[^()]|\([^()]*\))*\)|\[[^\]]*\]|:[\w-]+/gu, '').split(/[\s>+~]+/u).at(-1) ?? ''

function selfQueries(css: string): string[] {
  const all = blocks(css)
  const named = new Set(all.flatMap(({ path, body }) => [...body.matchAll(/container(?:-name)?:\s*([\w-]+)/gu)]
    .flatMap(([, name = '']) => (path.at(-1) ?? '').split(',').map(selector => `${name} ${subject(selector)}`))))
  return all.flatMap(({ path }) => path.flatMap((rule) => {
    const name = /^@container\s+([\w-]+)\s*\(/u.exec(rule)?.[1]
    if (name === undefined) return []
    return (path.at(-1) ?? '').split(',').filter(selector => named.has(`${name} ${subject(selector)}`)).map(selector => `${name}: ${selector.trim()}`)
  }))
}

describe('container queries', () => {
  it('reports a rule that styles the container it measures', () => {
    const css = '.page { container: page / inline-size; } .list { color: red; }'
    expect(selfQueries(`${css} @container page (max-width: 700px) { .page:has(> aside) { flex-direction: column; } .page > .list { width: 100%; } }`))
      .toEqual(['page: .page:has(> aside)'])
  })

  it('styles only elements inside the measured container', () => {
    expect(packageStylesheets().flatMap(file => selfQueries(readFileSync(file, 'utf8')).map(rule => `${file}: ${rule}`))).toEqual([])
  })
})
