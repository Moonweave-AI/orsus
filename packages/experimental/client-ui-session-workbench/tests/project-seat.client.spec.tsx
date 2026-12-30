// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { ProjectSeatProps } from '../src/client/ProjectSeat.tsx'
import { namedWorkspaceTitle, ProjectSeat } from '../src/client/ProjectSeat.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

it('names the project in a button that opens the files tool', () => {
  const openFiles = vi.fn()
  const props = { name: 'web', title: '/work/web', className: 'seat', labelClassName: 'label', openFiles, sessionId: 's1', useWorkspaces: (select: (view: unknown) => unknown) => select({ items: [] }), t: makeTranslate(en) }
  render(<ProjectSeat {...props as ProjectSeatProps} />)
  const button = screen.getByRole('button', { name: 'Project files · web' })
  expect(button.getAttribute('title')).toBe('/work/web')
  fireEvent.click(button)
  expect(openFiles).toHaveBeenCalledTimes(1)
})

it('names a workspace by the title it was given, not by its folder', () => {
  const items = [{ title: 'billing', path: '/work/files', sessionIds: ['s1'] }, { title: 'web', path: '/work/web', sessionIds: ['s2'] }]
  expect(namedWorkspaceTitle(items as never, 's1')).toBe('billing')
  expect(namedWorkspaceTitle(items as never, 's2')).toBeUndefined()
  expect(namedWorkspaceTitle(items as never, 's3')).toBeUndefined()
})

it('locks workspace switching once the session has started and opens Files directly', () => {
  const openFiles = vi.fn()
  const selectWorkspace = vi.fn(async () => undefined)
  const changeWorkingDirectory = vi.fn(async () => undefined)
  const props = {
    name: 'web',
    title: '/work/web',
    className: 'seat',
    labelClassName: 'label',
    openFiles,
    selectWorkspace,
    changeWorkingDirectory,
    sessionId: 's1',
    useWorkspaces: (select: (view: unknown) => unknown) => select({ items: [{ workspaceId: 'w1', title: 'web', path: '/work/web', sessionIds: ['s1'] }] }),
    useEnvironmentBinding: (select: (state: unknown) => unknown) => select(undefined),
    useSessionStarted: (select: (started: boolean) => unknown) => select(true),
    t: makeTranslate(en),
  }
  render(<ProjectSeat {...props as ProjectSeatProps} />)
  const button = screen.getByRole('button', { name: 'Project files · web' })
  expect(button.getAttribute('aria-haspopup')).toBeNull()
  fireEvent.click(button)
  expect(openFiles).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('menu')).toBeNull()
})

it('scopes saved workspaces to the active SSH device and ignores stale host titles', () => {
  const openFiles = vi.fn()
  const selectWorkspace = vi.fn(async () => undefined)
  const changeWorkingDirectory = vi.fn(async () => undefined)
  const items = [
    { workspaceId: 'w-host', title: 'MonnweaveAI', path: 'C:\\MonnweaveAI\\orsus', sessionIds: ['s1'], location: { kind: 'host' as const } },
    { workspaceId: 'w-ssh-1', title: 'aevetra', path: '/mnt/data2/aevetra', sessionIds: [], location: { kind: 'ssh' as const, profileId: 'gpu-1', hostLabel: 'gpu-box' } },
    { workspaceId: 'w-ssh-other', title: 'other-ssh', path: '/srv/other', sessionIds: [], location: { kind: 'ssh' as const, profileId: 'other-box', hostLabel: 'other-box' } },
  ]
  const props = {
    name: 'orsus',
    title: 'C:\\MonnweaveAI\\orsus',
    className: 'seat',
    labelClassName: 'label',
    openFiles,
    selectWorkspace,
    changeWorkingDirectory,
    sessionId: 's1',
    useWorkspaces: (select: (view: unknown) => unknown) => select({ items }),
    useEnvironmentBinding: (select: (state: unknown) => unknown) => select({
      current: {
        environmentId: 'env-ssh-1',
        provider: 'ssh',
        isolation: 'ssh',
        image: 'ssh/gpu-box@sha256:0',
        workspacePath: '/mnt/data2/aevetra',
        owner: { kind: 'ssh-profile', id: 'gpu-1' },
      },
    }),
    useSessionStarted: (select: (started: boolean) => unknown) => select(false),
    t: makeTranslate(en),
  }
  render(<ProjectSeat {...props as ProjectSeatProps} />)
  // Shows remote workspace name, never the stale host workspace title "MonnweaveAI".
  const button = screen.getByRole('button', { name: 'Project files · aevetra' })
  expect(button.getAttribute('aria-haspopup')).toBe('menu')
  fireEvent.click(button)
  expect(screen.getByRole('menuitemradio', { name: 'aevetra' })).toBeTruthy()
  expect(screen.queryByText('MonnweaveAI')).toBeNull()
  expect(screen.queryByText('other-ssh')).toBeNull()
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'aevetra' }))
  expect(selectWorkspace).toHaveBeenCalledWith(
    's1',
    items[1],
    expect.objectContaining({
      targetId: 'ssh:gpu-box',
      workspacePath: '/mnt/data2/aevetra',
    }),
  )
})
