/** spaceFailureText strips Host entity and UUID diagnostics while preserving plain sentences. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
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

it('replaces raw unrecognized diagnostics with localized user copy while keeping localized messages intact', async () => {
  const tEn = translator(en)
  const tZh = translator(zh)

  expect(spaceFailureText(new Error('ENOENT: no such file or directory'), tEn))
    .toBe(`${en['space.actionError']} (Original message: ENOENT: no such file or directory)`)
  const busy = spaceFailureText('SQLITE_BUSY: database is locked', tZh)
  expect(busy).toBe(`${zh['space.actionError']}（原始信息：SQLITE_BUSY: database is locked）`)
  // Wording a worded notice again adds nothing, and credentials never reach the screen.
  expect(spaceFailureText(busy, tZh)).toBe(busy)
  expect(spaceFailureText('GET https://ann:hunter2@host failed: Bearer abc.def', tEn)).not.toMatch(/hunter2|abc\.def/u)
  expect(spaceFailureText(new Error(tEn('mount.invalidPath')), tEn)).toBe(tEn('mount.invalidPath'))
  expect(spaceFailureText(new Error(tZh('mount.alreadyLinked', { name: 'Alpha' })), tZh))
    .toBe(tZh('mount.alreadyLinked', { name: 'Alpha' }))

  expect(zh['space.label']).toBe('空间')
  const enJson = JSON.parse(readFileSync(resolve(import.meta.dirname, '../locale/en.json'), 'utf8')) as Record<string, unknown>
  const zhJson = JSON.parse(readFileSync(resolve(import.meta.dirname, '../locale/zh.json'), 'utf8')) as Record<string, unknown>
  const collectValues = (node: unknown): string[] =>
    typeof node === 'string' ? [node] : typeof node === 'object' && node !== null ? Object.values(node).flatMap(collectValues) : []
  const forbidden = new RegExp(
    '\\b(?:token|tokens|budget|budgets|maxInlineBytes|projectTrashDirectory|maxUploadBytes|data-files|AUTONOMY_L0|taint|sink)\\b|预算',
    'iu',
  )
  for (const value of Object.values(en)) expect(value).not.toMatch(forbidden)
  for (const value of Object.values(zh)) expect(value).not.toMatch(forbidden)
  for (const value of collectValues(enJson)) expect(value).not.toMatch(forbidden)
  for (const value of collectValues(zhJson)) expect(value).not.toMatch(forbidden)
})
