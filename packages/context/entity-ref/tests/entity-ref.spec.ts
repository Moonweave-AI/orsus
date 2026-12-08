/** Unit tests for @moonweaveai/orsus-entity-ref URI codec, lossless scanner, and Cordis prefix registry. */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import EntityRefRegistry, {
  ENTITY_URI_SCHEME,
  LEGACY_ENTITY_URI_SCHEME,
  extractEntityRefs,
  formatEntityMarkdownLink,
  formatEntityUri,
  formatEntityWikilink,
  parseEntityUri,
  replaceEntityRefs,
  scanEntityRefs,
  stripEntityRefLinksToText,
  truncateEntitySafeText,
} from '../src/index.ts'

const disposers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose()
})

describe('orsus-entity-ref URI codec', () => {
  it('round-trips orsus://<kind>/<id> with optional space and anchor encoding', () => {
    expect(ENTITY_URI_SCHEME).toBe('orsus://')
    expect(LEGACY_ENTITY_URI_SCHEME).toBe('dsh://')
    const uri = formatEntityUri({
      kind: 'doc',
      id: 'notes/Q4 Plan',
      spaceId: 'sp-123',
      anchor: 'section 2',
    })
    expect(uri).toBe('orsus://doc/notes%2FQ4%20Plan?space=sp-123#section%202')
    expect(parseEntityUri(uri)).toEqual({
      kind: 'doc',
      id: 'notes/Q4 Plan',
      spaceId: 'sp-123',
      anchor: 'section 2',
      raw: uri,
    })
    expect(parseEntityUri('dsh://doc/notes%2FQ4%20Plan?space=sp-123#section%202')).toEqual({
      kind: 'doc',
      id: 'notes/Q4 Plan',
      spaceId: 'sp-123',
      anchor: 'section 2',
      raw: 'dsh://doc/notes%2FQ4%20Plan?space=sp-123#section%202',
    })
    expect(parseEntityUri('cantilune://doc/notes%2FQ4%20Plan?space=sp-123#section%202')).toEqual({
      kind: 'doc',
      id: 'notes/Q4 Plan',
      spaceId: 'sp-123',
      anchor: 'section 2',
      raw: 'cantilune://doc/notes%2FQ4%20Plan?space=sp-123#section%202',
    })
    expect(parseEntityUri('https://example.com')).toBeUndefined()
    expect(parseEntityUri('orsus://doc/')).toBeUndefined()
    expect(parseEntityUri('orsus://123bad/id')).toBeUndefined()
    expect(parseEntityUri('dsh://doc/')).toBeUndefined()
    expect(parseEntityUri('dsh://123bad/id')).toBeUndefined()
  })

  it('parses two-segment workspace/<kind>/<id> URIs and kind aliases across schemes', () => {
    expect(parseEntityUri('cantilune://workspace/doc/550e8400-e29b-41d4-a716-446655440000')).toEqual({
      kind: 'doc',
      id: '550e8400-e29b-41d4-a716-446655440000',
      raw: 'cantilune://workspace/doc/550e8400-e29b-41d4-a716-446655440000',
    })
    expect(parseEntityUri('orsus://workspace/task/CAN-42?space=sp-9#details')).toEqual({
      kind: 'task',
      id: 'CAN-42',
      spaceId: 'sp-9',
      anchor: 'details',
      raw: 'orsus://workspace/task/CAN-42?space=sp-9#details',
    })
    expect(parseEntityUri('dsh://workspace/page/doc-9')).toEqual({
      kind: 'doc',
      id: 'doc-9',
      raw: 'dsh://workspace/page/doc-9',
    })
    expect(parseEntityUri('orsus://page/p-1')?.kind).toBe('doc')
    expect(parseEntityUri('orsus://document/p-2')?.kind).toBe('doc')
    expect(parseEntityUri('orsus://objective/g-1')?.kind).toBe('goal')
    expect(parseEntityUri('orsus://member/u-1')?.kind).toBe('person')
    expect(parseEntityUri('cantilune://workspace/document/d-3')?.kind).toBe('doc')
    expect(parseEntityUri('orsus://workspace/objective/g-2')?.kind).toBe('goal')
    expect(parseEntityUri('orsus://workspace/member/u-2')?.kind).toBe('person')
    expect(parseEntityUri('orsus://workspace/doc')).toBeUndefined()
    expect(parseEntityUri('orsus://workspace/')).toBeUndefined()
    expect(parseEntityUri('orsus://workspace/doc/')).toBeUndefined()
  })

  it('formats Markdown links and wikilinks cleanly', () => {
    expect(formatEntityMarkdownLink({ kind: 'task', id: 'CAN-42', label: 'Fix auth' }))
      .toBe('[Fix auth](orsus://task/CAN-42)')
    expect(formatEntityWikilink({ kind: 'doc', id: 'doc-1', label: 'Architecture' }))
      .toBe('[[doc:doc-1|Architecture]]')
  })
})

describe('orsus-entity-ref lossless scanner', () => {
  it('scans canonical orsus:// and legacy orsus:// links, wikilinks, bare URIs, and shorthands while skipping code and escapes', () => {
    const sample = [
      'Check [Auth Spec](orsus://doc/doc-9?space=sp-1#overview), [Legacy](orsus://doc/doc-legacy), and CAN-42 plus [[goal:g-7|Ship v2]] and [[orsus://file/f-1|Old File]] and [[orsus://file/f-2|New File]].',
      '',
      'orsus://db/db-1',
      '',
      'orsus://db/db-legacy',
      '',
      'Inline code `CAN-99` and `orsus://task/CAN-100` and `orsus://task/CAN-100` and escaped \\[nope](orsus://doc/ignored) must not match.',
      '```ts',
      'const fake = "orsus://task/CAN-101 and orsus://task/CAN-101 and CAN-102 and [[doc:bad]]"',
      '```',
      'Trailing bare refs orsus://project/prj-3. And legacy orsus://project/prj-old!',
    ].join('\n')

    const matches = scanEntityRefs(sample)
    expect(matches.map(m => ({ kind: m.ref.kind, id: m.ref.id, display: m.ref.display, syntax: m.syntax, label: m.ref.label }))).toEqual([
      { kind: 'doc', id: 'doc-9', display: 'inline', syntax: 'markdown-link', label: 'Auth Spec' },
      { kind: 'doc', id: 'doc-legacy', display: 'inline', syntax: 'markdown-link', label: 'Legacy' },
      { kind: 'task', id: 'CAN-42', display: 'inline', syntax: 'shorthand', label: undefined },
      { kind: 'goal', id: 'g-7', display: 'inline', syntax: 'wikilink', label: 'Ship v2' },
      { kind: 'file', id: 'f-1', display: 'inline', syntax: 'wikilink', label: 'Old File' },
      { kind: 'file', id: 'f-2', display: 'inline', syntax: 'wikilink', label: 'New File' },
      { kind: 'db', id: 'db-1', display: 'embed', syntax: 'uri', label: undefined },
      { kind: 'db', id: 'db-legacy', display: 'embed', syntax: 'uri', label: undefined },
      { kind: 'project', id: 'prj-3', display: 'inline', syntax: 'uri', label: undefined },
      { kind: 'project', id: 'prj-old', display: 'inline', syntax: 'uri', label: undefined },
    ])

    const replaced = replaceEntityRefs('See CAN-42 and `CAN-42`.', m => `<${m.ref.kind}:${m.ref.id}>`)
    expect(replaced).toBe('See <task:CAN-42> and `CAN-42`.')
  })

  it('deduplicates extracted references across canonical orsus:// and legacy orsus:// while preserving first-seen order', () => {
    const refs = extractEntityRefs('CAN-7 relates to orsus://task/CAN-7 and orsus://task/CAN-7 and [[doc:d-1]] and CAN-7.')
    expect(refs.map(r => `${r.kind}:${r.id}`)).toEqual(['task:CAN-7', 'doc:d-1'])
  })

  it('scans two-segment workspace URIs and kind aliases inside markdown links and bare URIs', () => {
    const text = 'Read [Roadmap](cantilune://workspace/doc/uuid-1) with [Alice](orsus://member/u-1) and orsus://workspace/objective/g-9.'
    const matches = scanEntityRefs(text)
    expect(matches.map(m => ({ kind: m.ref.kind, id: m.ref.id, label: m.ref.label, syntax: m.syntax }))).toEqual([
      { kind: 'doc', id: 'uuid-1', label: 'Roadmap', syntax: 'markdown-link' },
      { kind: 'person', id: 'u-1', label: 'Alice', syntax: 'markdown-link' },
      { kind: 'goal', id: 'g-9', label: undefined, syntax: 'uri' },
    ])
  })

  it('truncates text safely without slicing inside entity links or URIs', () => {
    expect(truncateEntitySafeText('', 20)).toBe('')
    expect(truncateEntitySafeText('Hello world', 0)).toBe('')
    expect(truncateEntitySafeText('Short text', 20)).toBe('Short text')
    expect(truncateEntitySafeText('A very long plain sentence here', 12)).toBe('A very long…')

    const withLink = 'Review [Architecture Spec](cantilune://workspace/doc/550e8400-e29b-41d4-a716-446655440000) before Friday'
    // Budget counts visible label length ("Review " = 7, "Architecture Spec" = 17 => 24) rather than raw UUID length.
    expect(truncateEntitySafeText(withLink, 30)).toBe('Review [Architecture Spec](cantilune://workspace/doc/550e8400-e29b-41d4-a716-446655440000) befo…')
    // When the link itself would exceed remaining budget after leading plain text, stop cleanly before the link.
    expect(truncateEntitySafeText(withLink, 15)).toBe('Review…')
    // When the link starts at offset 0 and exceeds budget, keep the whole link intact rather than slicing inside it.
    expect(truncateEntitySafeText('[Architecture Spec](orsus://doc/d-1) tail', 10)).toBe('[Architecture Spec](orsus://doc/d-1)…')
    // Exact fit without truncation.
    expect(truncateEntitySafeText('See [Spec](orsus://doc/d-1)', 8)).toBe('See [Spec](orsus://doc/d-1)')
  })

  it('strips entity reference links and URIs to human-readable labels', () => {
    const input = 'Owner [Alice](orsus://member/u-1) updated [Q4 Plan](cantilune://workspace/doc/uuid-9) and [[goal:g-2|Ship]] plus orsus://workspace/task/CAN-7 and `orsus://doc/code`.'
    expect(stripEntityRefLinksToText(input)).toBe('Owner Alice updated Q4 Plan and Ship plus CAN-7 and `orsus://doc/code`.')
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
