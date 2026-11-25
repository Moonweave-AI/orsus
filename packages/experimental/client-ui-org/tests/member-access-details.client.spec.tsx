// @vitest-environment jsdom
/** Human member drawers display the scoped directory data and route selected assignments. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MemberAccessDetails } from '../src/workforce/MemberAccessDetails.tsx'
import { en } from '../src/workforce/locales.ts'
import type { WorkforceTranslate } from '../src/workforce/model.ts'

const messages: Readonly<Partial<Record<string, string>>> = en
const t: WorkforceTranslate = (key, params) =>
  (messages[key] ?? key).replace(/\{(\w+)\}/g, (_match, token: string) => String(params?.[token] ?? ''))

afterEach(cleanup)

it('shows membership, the visible assignments, and circles as independent blocks', () => {
  const openRole = vi.fn()
  render(<MemberAccessDetails t={t} spaceRole="Administrator" openRole={openRole} member={{
    assignments: [{ roleId: 'release-lead', role: 'Release Lead', circle: 'Platform' }],
    circles: [{ id: 'platform', name: 'Platform' }],
  }} />)
  expect(within(screen.getByRole('region', { name: 'Space access' })).getByText('Administrator')).toBeTruthy()
  const roles = within(screen.getByRole('region', { name: 'Organizational roles' }))
  expect(roles.getByText('Platform')).toBeTruthy()
  fireEvent.click(roles.getByRole('button', { name: 'Open Release Lead in Platform' }))
  expect(openRole).toHaveBeenCalledWith('release-lead')
  expect(within(screen.getByRole('region', { name: 'Circles' })).getByText('Platform')).toBeTruthy()
})

it('keeps distinct readable empty states when the viewer has no visible assignments or circles', () => {
  render(<MemberAccessDetails t={t} spaceRole="Member" member={{ circles: [], assignments: [] }} />)
  expect(screen.getByText('No visible role assignments.')).toBeTruthy()
  expect(screen.getByText('No visible circle memberships.')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
})
