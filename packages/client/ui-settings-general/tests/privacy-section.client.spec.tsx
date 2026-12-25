// @vitest-environment jsdom
/** Privacy settings that could not be read: the failed view and its retry. */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PrivacySection } from '../src/client/PrivacySection.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

it('reads the settings again from the failed view', () => {
  const ensureSettings = vi.fn(async () => {})
  const props = {
    t: (key: keyof typeof en) => en[key],
    usePrivacySettings: (select: (state: unknown) => unknown) => select({ view: undefined, error: 'offline', status: 'idle' }),
    ensureSettings,
    save: vi.fn(async () => {}),
  } as Parameters<typeof PrivacySection>[0]
  render(<PrivacySection {...props} />)
  expect(screen.getByRole('alert').textContent).toContain(en['privacy.loadFailed'])
  ensureSettings.mockClear()
  fireEvent.click(screen.getByRole('button', { name: en['privacy.retry'] }))
  expect(ensureSettings).toHaveBeenCalledOnce()
})
