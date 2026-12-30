// @vitest-environment jsdom
import { Context } from '@moonweaveai/cordis'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentType } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'

afterEach(() => { cleanup() })

describe('Files without a Space member identity', () => {
  it('shows the sign-in gate, and its button opens the Space member sign-in', async () => {
    const ctx = new Context()
    const members = vi.fn()
    const account = vi.fn()
    ctx.provide('layout', { selectPanel: () => {} } as never)
    ctx.provide('breadcrumbs', { register: () => () => {} } as never)
    ctx.provide('workspaceStore', { view: () => ({ items: [] }), load: () => Promise.resolve() } as never)
    ctx.provide('remote', { $on: () => () => {}, workspace: {} } as never)
    ctx.provide('remote.workspace', {} as never)
    ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => snapshot, subscribe: () => () => {} } as never)
    ctx.provide('uiSpaceMembers', { openSignIn: members, subscribe: () => () => {}, getSnapshot: () => ({ spaceId: null }) } as never)
    ctx.provide('uiSettingsAccount', { openSignIn: account } as never)
    ctx.provide('locale', new LocaleRuntime(ctx))
    await ctx.plugin(SlotRegistry).await()
    const pages: ComponentType[] = []
    const sections: ComponentType<{ t: (key: string) => string }>[] = []
    vi.spyOn(ctx.slots, 'register').mockImplementation(((spec: { name: string }, component: ComponentType) => {
      if (spec.name === 'main') pages.push(component)
      if (spec.name === 'sidebar.navigation') sections.push(component as never)
      return () => {}
    }) as never)
    vi.spyOn(ctx.slots, 'inject').mockImplementation(((_name: string, factory: () => () => void) => factory()) as never)
    const fork = ctx.plugin({ inject: [...inject], apply })
    await fork.await()
    const Page = pages[0]
    if (Page === undefined) throw new Error('the Files page did not register')
    render(<Page />)
    expect(screen.getByRole('status').textContent).toContain('Sign in as a Space member first.')
    fireEvent.click(screen.getByRole('button'))
    expect(members).toHaveBeenCalledOnce()
    expect(account).not.toHaveBeenCalled()
    cleanup()
    const Section = sections[0]
    if (Section === undefined) throw new Error('the Files sidebar section did not register')
    render(<Section t={key => key} />)
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Local files'])
    await fork.dispose()
  })
})

const snapshot = { revision: 0, signal: undefined }
