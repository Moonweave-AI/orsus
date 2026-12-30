// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { SessionFolder } from '@moonweaveai/orsus-client-ui-workspace/client'
import type { ProjectSeatProps } from '../src/client/ProjectSeat.tsx'
import { namedWorkspaceTitle, ProjectSeat } from '../src/client/ProjectSeat.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

it('names the project in a button that opens the files tool when folder selection is unavailable', () => {
  const openFiles = vi.fn()
  const props = {
    name: 'web',
    title: '/work/web',
    className: 'seat',
    labelClassName: 'label',
    openFiles,
    sessionId: 's1',
    useWorkspaces: (select: (view: unknown) => unknown) => select({ items: [] }),
    t: makeTranslate(en),
  }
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

it('reads locationOf, scopes saved folders to the active SSH device, and orders them by recency', () => {
  const openFiles = vi.fn()
  const selectFolder = vi.fn(async () => undefined)
  const pickFolder = vi.fn(async () => undefined)
  const sshLoc = { kind: 'ssh' as const, profileId: 'gpu-1', hostLabel: 'gpu-box' }
  const items = [
    { workspaceId: 'w-host', title: 'MonnweaveAI', path: 'C:\\MonnweaveAI\\orsus', sessionIds: ['s1'], location: { kind: 'host' as const } },
    { workspaceId: 'w-ssh-old', title: 'trainer', path: '/mnt/data2/trainer', sessionIds: [], location: sshLoc },
    { workspaceId: 'w-ssh-recent', title: 'webapp', path: '/mnt/data2/webapp', sessionIds: [], location: sshLoc },
    { workspaceId: 'w-ssh-other', title: 'other-ssh', path: '/srv/other', sessionIds: [], location: { kind: 'ssh' as const, profileId: 'other-box', hostLabel: 'other-box' } },
  ]
  const folder: SessionFolder = {
    location: sshLoc,
    path: '/mnt/data2/webapp',
    workspaceId: 'w-ssh-recent' as never,
    phase: 'pending',
    started: false,
  }
  const props = {
    name: 'orsus',
    title: 'C:\\MonnweaveAI\\orsus',
    className: 'seat',
    labelClassName: 'label',
    openFiles,
    selectFolder,
    pickFolder,
    foldersOf: () => [
      { location: sshLoc, path: '/mnt/data2/webapp' },
      { location: sshLoc, path: '/mnt/data2/trainer' },
    ],
    sessionId: 's1',
    useWorkspaces: (select: (view: unknown) => unknown) => select({ items }),
    useSessionFolder: (select: (state: SessionFolder | undefined) => unknown) => select(folder),
    useWorkspaceCopy: (select: (copy: unknown) => unknown) => select({
      chooseFolder: 'Choose folder',
      startedFolderNote: 'Choosing another folder opens a new conversation there',
    }),
    t: makeTranslate(en),
  }
  render(<ProjectSeat {...props as ProjectSeatProps} />)
  const button = screen.getByRole('button', { name: 'Project files · webapp' })
  expect(button.getAttribute('title')).toBe('gpu-box:/mnt/data2/webapp')
  expect(button.getAttribute('aria-haspopup')).toBe('menu')
  fireEvent.click(button)
  const radios = screen.getAllByRole('menuitemradio')
  expect(radios.slice(0, 2).map(node => node.textContent)).toEqual(['webapp', 'trainer'])
  expect(screen.queryByText('MonnweaveAI')).toBeNull()
  expect(screen.queryByText('other-ssh')).toBeNull()
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'trainer' }))
  expect(selectFolder).toHaveBeenCalledWith('s1', sshLoc, '/mnt/data2/trainer')
})

it('shows Choose folder when the chosen device has no folder yet and opens the picker on that device', () => {
  const openFiles = vi.fn()
  const selectFolder = vi.fn(async () => undefined)
  const pickFolder = vi.fn(async () => undefined)
  const sshLoc = { kind: 'ssh' as const, profileId: 'fresh-box', hostLabel: 'fresh-box' }
  const folder: SessionFolder = {
    location: sshLoc,
    phase: 'pending',
    started: false,
  }
  const props = {
    name: 'No workspace',
    title: 'Choose a folder to continue',
    className: 'seat',
    labelClassName: 'label',
    openFiles,
    selectFolder,
    pickFolder,
    sessionId: 's1',
    useWorkspaces: (select: (view: unknown) => unknown) => select({
      items: [{ workspaceId: 'w-host', title: 'local', path: '/Users/alice/local', sessionIds: [], location: { kind: 'host' as const } }],
    }),
    useSessionFolder: (select: (state: SessionFolder | undefined) => unknown) => select(folder),
    useWorkspaceCopy: (select: (copy: unknown) => unknown) => select({
      chooseFolder: 'Choose folder',
      startedFolderNote: 'Choosing another folder opens a new conversation there',
    }),
    t: makeTranslate(en),
  }
  render(<ProjectSeat {...props as ProjectSeatProps} />)
  const button = screen.getByRole('button', { name: 'Project files · Choose folder' })
  fireEvent.click(button)
  expect(screen.queryByText('local')).toBeNull()
  fireEvent.click(screen.getByRole('menuitem', { name: 'Choose directory…' }))
  expect(pickFolder).toHaveBeenCalledWith('s1', { location: sshLoc })
})

it('keeps a started conversation on its folder, explains that another choice opens a new conversation, and routes selection through selectFolder', () => {
  const openFiles = vi.fn()
  const selectFolder = vi.fn(async () => undefined)
  const pickFolder = vi.fn(async () => undefined)
  const hostLoc = { kind: 'host' as const }
  const items = [
    { workspaceId: 'w1', title: 'web', path: '/work/web', sessionIds: ['s1'], location: hostLoc },
    { workspaceId: 'w2', title: 'api', path: '/work/api', sessionIds: [], location: hostLoc },
  ]
  const folder: SessionFolder = {
    location: hostLoc,
    path: '/work/web',
    workspaceId: 'w1' as never,
    phase: 'ready',
    started: true,
  }
  const props = {
    name: 'web',
    title: '/work/web',
    className: 'seat',
    labelClassName: 'label',
    openFiles,
    selectFolder,
    pickFolder,
    sessionId: 's1',
    useWorkspaces: (select: (view: unknown) => unknown) => select({ items }),
    useSessionFolder: (select: (state: SessionFolder | undefined) => unknown) => select(folder),
    useWorkspaceCopy: (select: (copy: unknown) => unknown) => select({
      chooseFolder: 'Choose folder',
      startedFolderNote: 'Choosing another folder opens a new conversation there',
    }),
    t: makeTranslate(en),
  }
  render(<ProjectSeat {...props as ProjectSeatProps} />)
  const button = screen.getByRole('button', { name: 'Project files · web' })
  expect(button.getAttribute('aria-haspopup')).toBe('menu')
  fireEvent.click(button)
  expect(screen.getByText('Choosing another folder opens a new conversation there')).toBeTruthy()
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'api' }))
  expect(selectFolder).toHaveBeenCalledWith('s1', hostLoc, '/work/api')
})
