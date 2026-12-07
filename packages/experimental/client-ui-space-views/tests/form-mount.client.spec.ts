/** Form port mapping. A missing host service stays a local refusal. */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { RemoteError } from '@moonweaveai/cantilune-typert-protocol'
import { FormView } from '../src/form/FormView.tsx'
import { isFormPort, registerFormView, submitForm } from '../src/form/mount.ts'
import type { FormSubmitRequest } from '../src/form/types.ts'

const request: FormSubmitRequest = { viewId: 'view', requestId: 'req', title: 'Hello', fields: [] }
const signal = new AbortController().signal

function context(service?: unknown): Context {
  const ctx = new Context()
  if (service !== undefined) ctx.provide('remote.form', service as never)
  return ctx
}

describe('isFormPort', () => {
  it('accepts only an object with a submit function', () => {
    expect(isFormPort(undefined)).toBe(false)
    expect(isFormPort(null)).toBe(false)
    expect(isFormPort(1)).toBe(false)
    expect(isFormPort('form')).toBe(false)
    expect(isFormPort([])).toBe(false)
    expect(isFormPort({})).toBe(false)
    expect(isFormPort({ submit: 1 })).toBe(false)
    expect(isFormPort({ submit: () => undefined })).toBe(true)
  })
})

describe('submitForm', () => {
  it('refuses a missing or unusable port', async () => {
    expect(await submitForm(context(), request, signal)).toEqual({ ok: false, code: 'form/unavailable' })
    expect(await submitForm(context({ submit: 'no' }), request, signal)).toEqual({ ok: false, code: 'form/unavailable' })
  })

  it('returns the host value and maps known failure codes', async () => {
    const value = { pageId: 'page', automations: 'ran' as const, unstored: [], aborted: false }
    const ok = context({ submit: async () => ({ ok: true, value }) })
    expect(await submitForm(ok, request, signal)).toEqual({ ok: true, value })
    const invalid = context({
      submit: async () => ({ ok: false, error: new RemoteError('form/invalid', 'no', { reason: 'limit' }) }),
    })
    expect(await submitForm(invalid, request, signal)).toEqual({ ok: false, code: 'form/invalid', reason: 'limit' })
    const codes = [
      'form/unauthenticated', 'form/forbidden', 'form/not-found', 'form/conflict', 'form/cancelled', 'form/unavailable',
    ] as const
    for (const code of codes) {
      const ctx = context({ submit: async () => ({ ok: false, error: new RemoteError(code, 'no', {}) }) })
      expect(await submitForm(ctx, request, signal)).toEqual({ ok: false, code })
    }
    const cancelled = context({
      submit: async () => ({ ok: false, error: new RemoteError('gateway/cancelled', 'no', {}) }),
    })
    expect(await submitForm(cancelled, request, signal)).toEqual({ ok: false, code: 'form/cancelled' })
    const internal = context({
      submit: async () => ({ ok: false, error: new RemoteError('gateway/internal', 'no', {}) }),
    })
    expect(await submitForm(internal, request, signal)).toEqual({ ok: false, code: 'form/unavailable' })
  })

  it('propagates a port that rejects', async () => {
    const ctx = context({ submit: async () => { throw new Error('socket') } })
    await expect(submitForm(ctx, request, signal)).rejects.toThrow('socket')
  })
})

describe('registerFormView', () => {
  async function injected(port: unknown) {
    const access = {}
    const registered: { entry: { inject: () => Record<string, unknown> }; component: unknown }[] = []
    const scope = {
      get: () => port,
      uiSpaceMemberAccess: access,
      slots: {
        inject: (_name: string, register: () => void) => { register() },
        register: (entry: { inject: () => Record<string, unknown> }, component: unknown) => { registered.push({ entry, component }) },
      },
    }
    const ctx = {
      effect: (run: () => void) => { run() },
      locale: { register: vi.fn() },
      inject: (_names: readonly string[], run: (scope: unknown) => void) => { run(scope) },
    }
    registerFormView(ctx as never)
    const [row] = registered
    if (row === undefined) throw new Error('form view was not registered')
    return { props: row.entry.inject(), component: row.component, access }
  }

  it('registers the renderer with the Host editor calls and returns null for refused calls', async () => {
    const settings = { fields: [], submitter: 'members', onSubmit: [] }
    const port = {
      getEditor: vi.fn(async () => ({ ok: true, value: { settings, rules: [] } })),
      saveSettings: vi.fn(async () => ({ ok: true, value: settings })),
    }
    const { props, component, access } = await injected(port)
    expect(component).toBe(FormView)
    expect(props['access']).toBe(access)
    const loadEditor = props['loadEditor'] as (viewId: string, signal: AbortSignal) => Promise<unknown>
    const saveSettings = props['saveSettings'] as (request: unknown, signal: AbortSignal) => Promise<unknown>
    expect(await loadEditor('v', signal)).toEqual({ settings, rules: [] })
    expect(await saveSettings({ viewId: 'v', settings }, signal)).toEqual(settings)
    port.getEditor.mockResolvedValueOnce({ ok: false } as never)
    port.saveSettings.mockResolvedValueOnce({ ok: false } as never)
    expect(await loadEditor('v', signal)).toBeNull()
    expect(await saveSettings({ viewId: 'v', settings }, signal)).toBeNull()
  })
})
