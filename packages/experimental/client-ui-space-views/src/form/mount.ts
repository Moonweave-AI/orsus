/** Registration of the saved form view. The submit callback resolves the host port when the user submits. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-client-locale/client'
import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import type {} from '@moonweaveai/cantilune-client-ui-space/client'
import type {} from '@moonweaveai/cantilune-experimental-client-ui-space-views/remote'
import { FormView } from './FormView.tsx'
import { en, FORM_NS, zh, type SpaceFormKey } from './locales.ts'
import type { FormPort } from './port.ts'
import type { FormClientResult, FormFailureCode, FormSubmitRequest } from './types.ts'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Space form view copy. */
    'space-form': SpaceFormKey
  }
}

/** The kind the form renderer registers under in `space.view`. */
export const FORM_VIEW_KIND = 'form'

/**
 * Submit through `remote.form` at call time. A missing port does not block the other view kinds.
 * @param ctx - Client Context. `remote.form` is read when the user submits, not when the view renders.
 * @param request - form, attempt id, title, and plain-text fields.
 * @param signal - cancels the attempt.
 * @returns the host result, or a local refusal when the port is absent or the code is not one this view shows.
 */
export async function submitForm(ctx: ClientContext, request: FormSubmitRequest, signal: AbortSignal): Promise<FormClientResult> {
  const service: unknown = ctx.get('remote.form')
  if (!isFormPort(service)) return { ok: false, code: 'form/unavailable' }
  const result = await service.submit(request, signal)
  if (result.ok) return { ok: true, value: result.value }
  if (result.error.code === 'form/invalid') return { ok: false, code: 'form/invalid', reason: result.error.details.reason }
  return { ok: false, code: failureCode(result.error.code) }
}

/**
 * Register the form dictionaries and renderer.
 * @param ctx - Client Context carrying the slot and locale services.
 */
export function registerFormView(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(FORM_NS, { zh, en }), 'client-ui-space-views: form dictionaries')
  ctx.inject(['slots', 'uiSpaceMemberAccess', 'remote.form'], (scope) => {
    const port = scope.get('remote.form') as ClientContext['remote']['form']
    const access = scope.uiSpaceMemberAccess
    scope.slots.inject('space.view', () => scope.slots.register({
      name: 'space.view', key: FORM_VIEW_KIND, locale: FORM_NS,
      inject: () => ({
        submit: (request: FormSubmitRequest, signal: AbortSignal) => submitForm(scope, request, signal),
        access,
        loadEditor: async (viewId, signal) => {
          const result = await port.getEditor({ viewId }, signal)
          return result.ok ? result.value : null
        },
        saveSettings: async (request, signal) => {
          const result = await port.saveSettings(request, signal)
          return result.ok ? result.value : null
        },
      }),
    }, FormView))
  })
}

/**
 * Whether a context service is the form port.
 * @param value - value returned by `ctx.get`.
 * @returns true when `submit` is a function.
 */
export function isFormPort(value: unknown): value is FormPort {
  if (typeof value !== 'object' || value === null || !('submit' in value)) return false
  return typeof value.submit === 'function'
}

function failureCode(code: string): Exclude<FormFailureCode, 'form/invalid'> {
  switch (code) {
    case 'gateway/cancelled':
      return 'form/cancelled'
    case 'form/unauthenticated':
    case 'form/forbidden':
    case 'form/not-found':
    case 'form/conflict':
    case 'form/cancelled':
    case 'form/rate-limited':
    case 'form/outcome-unknown':
    case 'form/unavailable':
      return code
    default:
      return 'form/unavailable'
  }
}
