// @vitest-environment jsdom
/** Privacy preferences stay consistent with the current Host revision. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import type { SettingsMirrorSnapshot } from '@moonweaveai/cantilune-client-ui-settings/client'
import { afterEach, expect, it, vi } from 'vitest'
import { PRIVACY_NAMESPACE, PrivacySection, type PrivacyKey } from '../src/client/PrivacySection.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

function settings(revision: number, diagnosticsEnabled: boolean): SettingsMirrorSnapshot {
  return {
    status: 'ready', error: null,
    view: {
      writable: true, hasDocument: true,
      namespaces: [{ ns: PRIVACY_NAMESPACE, revision, value: { diagnosticsEnabled, localIndexingEnabled: true },
        schema: {}, autoGenerate: false, applies: 'live', secrets: [] }],
    },
  }
}

it('writes the displayed revision and retains confirmed preferences after a failed update', async () => {
  const firstWrite = Promise.withResolvers<undefined>()
  const save = vi.fn<(key: PrivacyKey, enabled: boolean, revision: number) => Promise<void>>()
    .mockReturnValueOnce(firstWrite.promise)
    .mockResolvedValueOnce(undefined)
  const ensureSettings = async (): Promise<void> => { await Promise.resolve() }
  const ui = (source: SettingsMirrorSnapshot) => <PrivacySection usePrivacySettings={select => select(source)}
    ensureSettings={ensureSettings} save={save} t={makeTranslate(en)} />
  const view = render(ui(settings(3, true)))
  const diagnostics = screen.getByRole('switch', { name: en['privacy.telemetry.title'] })
  const indexing = screen.getByRole('switch', { name: en['privacy.indexing.title'] })
  fireEvent.click(diagnostics)
  expect(save).toHaveBeenCalledWith('diagnosticsEnabled', false, 3)
  expect(indexing).toHaveProperty('disabled', true)
  expect(diagnostics.getAttribute('aria-checked')).toBe('true')
  await act(async () => { firstWrite.reject(new Error('profile write refused')) })
  expect(screen.getByRole('alert').textContent).toBe(en['privacy.saveFailed'])
  expect(diagnostics.getAttribute('aria-checked')).toBe('true')
  await act(async () => { fireEvent.click(diagnostics) })
  view.rerender(ui(settings(4, false)))
  expect(diagnostics.getAttribute('aria-checked')).toBe('false')
  expect(screen.queryByRole('alert')).toBeNull()
})
