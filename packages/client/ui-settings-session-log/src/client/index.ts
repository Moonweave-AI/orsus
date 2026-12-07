/** General settings companion for the Host Session-log upload configuration. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-client-locale/client'
import type {} from '@moonweaveai/cantilune-client-ui-settings/client'
import type {} from '@moonweaveai/cantilune-client-ui-layout/client'
import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import type {} from '@moonweaveai/cantilune-api-remotes/client'
import type {} from '@moonweaveai/cantilune-api-session-controller/client'
import { UploadPreference, type UploadSettings } from './upload-preference.ts'
import { UploadRow, UploadToast, type UploadInjected } from './UploadRow.tsx'
import { StorageRow, StorageFailureError, type StorageInjected, type StoragePort } from './StorageRow.tsx'
import { en, zh } from './locales.ts'
export type { StorageFailure, StoragePort, StorageSelection, StorageUsage } from './StorageRow.tsx'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** API Session-log preference copy. */
    'settings.sessionLog': keyof typeof en
  }
}

/** Services used by the browser companion. */
export const inject = ['slots', 'locale', 'configForms', 'remote', 'remote.session']

/**
 * Adapt the Session Remote namespace to the storage row's port.
 * @param remote - the `session` Remote namespace.
 * @returns the port; every failure rejects with a {@link StorageFailureError}.
 */
export function storagePort(remote: Context['remote']['session']): StoragePort {
  return {
    async usage(signal) {
      const result = await remote.storageUsage({}, signal)
      if (!result.ok) throw new StorageFailureError('failed')
      return { sessions: result.value.sessions, bytes: result.value.bytes }
    },
    async prune({ days, expected }, signal) {
      const result = await remote.prune({
        olderThanDays: days, dryRun: expected === undefined, ...expected === undefined ? {} : { expectedSessions: expected },
      }, signal)
      if (result.ok) return { sessions: result.value.sessions, bytes: result.value.bytes, removed: result.value.removed }
      const details = result.error.details as { reason?: string } | undefined
      if (result.error.code === 'session/prune-refused') {
        throw new StorageFailureError(details?.reason === 'owner-only' ? 'ownerOnly' : 'changed')
      }
      throw new StorageFailureError('failed')
    },
  }
}

/**
 * Register the preference while its Host configuration is available.
 * @param ctx - browser plugin context.
 */
export function apply(ctx: Context): void {
  const locale = 'settings.sessionLog'
  const namespace = 'session-log-cantilune'
  ctx.effect(() => ctx.locale.register(locale, { en, zh }))
  const t = ctx.locale.bind(locale)
  const form = ctx.configForms.get<UploadSettings>(namespace)
  const preference = new UploadPreference(form)
  const face = (): UploadInjected => ({
    hooks: { upload: form, mutation: preference.state },
    setEnabled: enabled => preference.setEnabled(enabled),
    dismiss: () => { preference.dismiss() },
  })
  ctx.effect(() => ctx.configForms.whileServed([namespace], () => ctx.slots.inject('settings.general.item', () =>
    ctx.slots.register({ name: 'settings.general.item', id: namespace, order: 90, locale, inject: face }, UploadRow))))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'session-log-upload-toast', locale, inject: face,
  }, UploadToast))
  const storage = (): StorageInjected => ({ port: storagePort(ctx.remote.session) })
  ctx.effect(() => ctx.slots.inject('settings.general.item', () =>
    ctx.slots.register({ name: 'settings.general.item', id: 'session-storage', order: 91, locale, inject: storage }, StorageRow)))
  ctx.effect(() => ctx.slots.inject('settings.section', () =>
    ctx.slots.register({ name: 'settings.section', id: 'session-log', order: 75, label: () => t('nav'), locale, inject: storage }, StorageRow)))
}
