/** Unit tests for @moonweaveai/dsh-entity-ref URI codec, lossless scanner, and Cordis prefix registry. */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import EntityRefRegistry, {
  extractEntityRefs,
  formatEntityMarkdownLink,
  formatEntityUri,
  formatEntityWikilink,
  parseEntityUri,
  replaceEntityRefs,
  scanEntityRefs,
} from '../src/index.ts'

const disposers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose()
})

describe('dsh-entity-ref URI codec', () => {
  it('round-trips dsh://<kind>/<id> with optional space and anchor encoding', () => {
    const uri = formatEntityUri({
      kind: 'doc',
      id: 'notes/Q4 Plan',
      spaceId: 'sp-123',
      anchor: 'section 2',
    })
    expect(uri).toBe('dsh://doc/notes%2FQ4%20Plan?space=sp-123#section%202')
    expect(parseEntityUri(uri)).toEqual({
      kind: 'doc',
      id: 'notes/Q4 Plan',
      spaceId: 'sp-123',
      anchor: 'section 2',
      raw: uri,
    })
    expect(parseEntityUri('https://example.com')).toBeUndefined()
    expect(parseEntityUri('dsh://doc/')).toBeUndefined()
    expect(parseEntityUri('dsh://123bad/id')).toBeUndefined()
  })

  it('formats Markdown links and wikilinks cleanly', () => {
    expect(formatEntityMarkdownLink({ kind: 'task', id: 'CAN-42', label: 'Fix auth' }))
      .toBe('[Fix auth](dsh://task/CAN-42)')
    expect(formatEntityWikilink({ kind: 'doc', id: 'doc-1', label: 'Architecture' }))
      .toBe('[[doc:doc-1|Architecture]]')
  })
})

describe('dsh-entity-ref lossless scanner', () => {
  it('scans links, wikilinks, bare URIs, and shorthands while skipping fenced code, inline code, and escapes', () => {
    const sample = [
      'Check [Auth Spec](dsh://doc/doc-9?space=sp-1#overview) and CAN-42 plus [[goal:g-7|Ship v2]].',
      '',
      'dsh://db/db-1',
      '',
      'Inline code `CAN-99` and `dsh://task/CAN-100` and escaped \\[nope](dsh://doc/ignored) must not match.',
      '```ts',
      'const fake = "dsh://task/CAN-101 and CAN-102 and [[doc:bad]]"',
      '```',
      'Trailing bare ref dsh://project/prj-3.',
    ].join('\n')

    const matches = scanEntityRefs(sample)
    expect(matches.map(m => ({ kind: m.ref.kind, id: m.ref.id, display: m.ref.display, syntax: m.syntax, label: m.ref.label }))).toEqual([
      { kind: 'doc', id: 'doc-9', display: 'inline', syntax: 'markdown-link', label: 'Auth Spec' },
      { kind: 'task', id: 'CAN-42', display: 'inline', syntax: 'shorthand', label: undefined },
      { kind: 'goal', id: 'g-7', display: 'inline', syntax: 'wikilink', label: 'Ship v2' },
      { kind: 'db', id: 'db-1', display: 'embed', syntax: 'uri', label: undefined },
      { kind: 'project', id: 'prj-3', display: 'inline', syntax: 'uri', label: undefined },
    ])

    const replaced = replaceEntityRefs('See CAN-42 and `CAN-42`.', m => `<${m.ref.kind}:${m.ref.id}>`)
    expect(replaced).toBe('See <task:CAN-42> and `CAN-42`.')
  })

  it('deduplicates extracted references while preserving first-seen order', () => {
    const refs = extractEntityRefs('CAN-7 relates to dsh://task/CAN-7 and [[doc:d-1]] and CAN-7.')
    expect(refs.map(r => `${r.kind}:${r.id}`)).toEqual(['task:CAN-7', 'doc:d-1'])
  })
})

describe('EntityRefRegistry Cordis service', () => {
  it('supports plugin-registered shorthand prefix rules with deterministic disposal', async () => {
    const ctx = new Context()
    disposers.push(() => ctx.fiber.dispose())
    await ctx.plugin(EntityRefRegistry)
    const dispose = ctx.entityRefs.registerPrefix({
      name: 'rfc-doc',
      kind: 'doc',
      pattern: /\b(RFC-\d+)\b/u,
    })
    expect(ctx.entityRefs.extract('Review RFC-108 and CAN-12').map(r => `${r.kind}:${r.id}`))
      .toEqual(['doc:RFC-108', 'task:CAN-12'])
    dispose()
    expect(ctx.entityRefs.extract('Review RFC-108 and CAN-12').map(r => `${r.kind}:${r.id}`))
      .toEqual(['task:CAN-12'])
  })
})
