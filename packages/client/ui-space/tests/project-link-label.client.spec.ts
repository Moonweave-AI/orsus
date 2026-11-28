/** A stored project link is named by its provider's list, and says so when the list cannot name it. */
import { expect, it } from 'vitest'
import { projectLinkLabel } from '../src/client/SpaceProjectLinks.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])
type List = Parameters<typeof projectLinkLabel>[0]

it('names a link from a ready list and reports an unreadable one otherwise', () => {
  const ready = { state: 'ready', items: [{ id: 'team-1', label: 'Platform' }] } as object as List
  expect(projectLinkLabel(ready, 'team-1', t)).toBe('Platform')
  expect(projectLinkLabel(ready, 'team-2', t)).toBe(t('work.links.unavailable', { id: 'team-2' }))
  expect(projectLinkLabel({ state: 'loading' } as object as List, 'team-1', t)).toBe(t('work.links.unavailable', { id: 'team-1' }))
  expect(projectLinkLabel(undefined, 'team-1', t)).toBe(t('work.links.unavailable', { id: 'team-1' }))
})
