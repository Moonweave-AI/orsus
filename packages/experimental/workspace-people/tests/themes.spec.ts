/** Theme actions over the per-member preferences. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})
async function fixture() {
  const host = await setup()
  hosts.push(host)
  return host
}
const idOf = (result: { ok: boolean; value?: unknown }): string => result.value as string

describe('themes', () => {
  it('lists the built-in themes and the member custom themes with only one active', async () => {
    const { act, domain, human, owner, member } = await fixture()
    const builtins = domain.query('theme', {}, human(owner)).items
    expect(builtins.map(row => row.id)).toEqual([
      'contrast-dark', 'contrast-light', 'dark', 'dusk', 'ember', 'forest', 'graphite', 'light', 'midnight', 'onyx', 'paper', 'sepia', 'tide',
    ])
    expect(builtins.filter(row => row['active'] === true).map(row => row.id)).toEqual(['light'])
    const saved = await act('saveTheme', { name: 'Late focus', base: 'dark', accent: 5, density: 'compact' }, human(owner))
    expect(saved.ok).toBe(true)
    const id = idOf(saved)
    expect(domain.get('theme', EntityId(id), human(owner))).toMatchObject({ name: 'Late focus', base: 'dark', accent: 5, density: 'compact', builtin: false, active: false })
    expect(domain.query('theme', { limit: 2 }, human(owner)).nextCursor).not.toBeNull()
    expect(domain.get('theme', EntityId(id), human(member))).toBeUndefined()
    expect(domain.get('theme', EntityId('nothing'), human(owner))).toBeUndefined()
  })

  it('saves, updates, uses, and deletes a theme with undo', async () => {
    const { act, undo, domain, human, owner } = await fixture()
    const created = await act('saveTheme', { name: 'Calm', base: 'light', accent: 2, density: 'comfortable' }, human(owner))
    const id = idOf(created)
    expect((await undo(created, human(owner))).ok).toBe(true)
    expect(domain.get('theme', EntityId(id), human(owner))).toBeUndefined()

    const second = idOf(await act('saveTheme', { name: 'Calm', base: 'light', accent: 2, density: 'comfortable' }, human(owner)))
    const updated = await act('saveTheme', { id: second, name: 'Calmer', base: 'dark', accent: 3, density: 'compact' }, human(owner))
    expect(updated.ok).toBe(true)
    expect(domain.get('theme', EntityId(second), human(owner))).toMatchObject({ name: 'Calmer', base: 'dark', accent: 3, density: 'compact' })
    expect((await undo(updated, human(owner))).ok).toBe(true)
    expect(domain.get('theme', EntityId(second), human(owner))).toMatchObject({ name: 'Calm', base: 'light', accent: 2, density: 'comfortable' })

    const used = await act('useTheme', { id: second }, human(owner))
    expect(used.ok).toBe(true)
    expect(domain.get('theme', EntityId(second), human(owner))).toMatchObject({ active: true })
    expect(domain.get('theme', EntityId('light'), human(owner))).toMatchObject({ active: false })
    const reverted = await undo(used, human(owner))
    expect(reverted.ok).toBe(true)
    expect(domain.get('theme', EntityId('light'), human(owner))).toMatchObject({ active: true })

    const removed = await act('deleteTheme', { id: second }, human(owner))
    expect(removed.ok).toBe(true)
    expect(domain.get('theme', EntityId(second), human(owner))).toBeUndefined()
    expect((await undo(removed, human(owner))).ok).toBe(true)
    expect(domain.query('theme', {}, human(owner)).items.filter(row => row['builtin'] === false)).toHaveLength(1)
  })

  it('uses a dark theme in the dark slot', async () => {
    const { act, domain, human, owner } = await fixture()
    const dark = idOf(await act('saveTheme', { name: 'Night', base: 'dark', accent: 4, density: 'comfortable' }, human(owner)))
    await act('useTheme', { id: dark }, human(owner))
    expect(domain.get('theme', EntityId(dark), human(owner))).toMatchObject({ active: true })
    expect(domain.get('theme', EntityId('dark'), human(owner))).toMatchObject({ active: false })
  })

  it('refuses invalid saves and changes to built-in or unknown themes', async () => {
    const { act, human, owner, agent } = await fixture()
    await act('saveTheme', { name: 'Calm', base: 'light', accent: 2, density: 'comfortable' }, human(owner))
    await expect(act('saveTheme', { name: 'calm', base: 'light', accent: 1, density: 'compact' }, human(owner))).resolves.toMatchObject({ reason: { key: 'error.preferences.theme-name-taken' } })
    await expect(act('saveTheme', { name: 'x'.repeat(33), base: 'light', accent: 1, density: 'compact' }, human(owner))).resolves.toMatchObject({ status: 'invalid' })
    await expect(act('saveTheme', { id: 'light', name: 'Mine', base: 'light', accent: 1, density: 'compact' }, human(owner))).resolves.toMatchObject({ reason: { key: 'theme.built-in' } })
    await expect(act('saveTheme', { id: 'custom:gone', name: 'Mine', base: 'light', accent: 1, density: 'compact' }, human(owner))).resolves.toMatchObject({ reason: { key: 'theme.not-found' } })
    await expect(act('deleteTheme', { id: 'dark' }, human(owner))).resolves.toMatchObject({ reason: { key: 'theme.built-in' } })
    await expect(act('useTheme', { id: 'custom:gone' }, human(owner))).resolves.toMatchObject({ reason: { key: 'theme.not-found' } })
    await expect(act('saveTheme', { name: 'Agent', base: 'light', accent: 1, density: 'compact' }, agent('full'))).resolves.toMatchObject({ reason: { key: 'people.human-only' } })
    await expect(act('deleteTheme', { id: 'x' }, agent('full'))).resolves.toMatchObject({ reason: { key: 'people.human-only' } })
    await expect(act('useTheme', { id: 'x' }, agent('full'))).resolves.toMatchObject({ reason: { key: 'people.human-only' } })
    await expect(act('restoreAppearance', { side: 'lightThemeId', id: 'light', mode: 'system' }, agent('full'))).resolves.toMatchObject({ reason: { key: 'people.human-only' } })
  })
})
