/** spaceFailureText strips Host entity and UUID diagnostics while preserving plain sentences. */
import { expect, it } from 'vitest'
import { spaceFailureText } from '../src/client/SpaceErrorBanner.tsx'
import { en, zh, type SpaceKey } from '../src/client/locales.ts'
import type { SpaceTranslate } from '../src/client/SpacePage.tsx'

function translator(table: Record<SpaceKey, string>): SpaceTranslate {
  return (key, values) => {
    let text = table[key]
    if (values !== undefined) {
      for (const [name, value] of Object.entries(values)) {
        text = text.replaceAll(`{${name}}`, String(value))
      }
    }
    return text
  }
}

it('replaces Host diagnostics carrying entity identifiers or UUIDs with localized user copy', () => {
  const tEn = translator(en)
  const tZh = translator(zh)

  for (const diagnostic of [
    new Error("page 'p-secret-42' does not exist"),
    new Error("Space 'sp_internal_01' is archived"),
    new Error("member 'principal-99' cannot edit"),
    new Error("plan item 'item-7' failed validation"),
    'Record 550e8400-e29b-41d4-a716-446655440000 could not be opened',
  ]) {
    const renderedEn = spaceFailureText(diagnostic, tEn)
    expect(renderedEn).toBe(en['space.actionError'])
    expect(renderedEn).not.toMatch(/p-secret-42|sp_internal_01|principal-99|item-7|550e8400/u)

    const renderedZh = spaceFailureText(diagnostic, tZh)
    expect(renderedZh).toBe(zh['space.actionError'])
  }

  const mounted = spaceFailureText(new Error("workspace 'ws-raw-id' is already mounted"), tEn)
  expect(mounted).toBe(en['mount.taken'])
  expect(mounted).not.toContain('ws-raw-id')

  const duplicate = spaceFailureText(new Error("A Space named 'Product' already exists"), tEn)
  expect(duplicate).toBe(tEn('space.duplicateName', { name: 'Product' }))
})

it('keeps plain sentences without internal identifiers unchanged', () => {
  const tEn = translator(en)
  const tZh = translator(zh)

  expect(spaceFailureText(new Error('Network connection lost. Check your proxy and try again.'), tEn))
    .toBe('Network connection lost. Check your proxy and try again.')
  expect(spaceFailureText('The folder is read-only.', tEn)).toBe('The folder is read-only.')
  expect(spaceFailureText(new Error('连接已中断，请稍后重试。'), tZh)).toBe('连接已中断，请稍后重试。')
})
