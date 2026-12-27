/** Owns the message Remote contribution and one reconnecting health observation for the page. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-plugin-manager/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-experimental-api-messages/remote'
import { RemoteStreamCarrierError } from '@moonweaveai/orsus-api-gateway/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { TypertRemoteContribution } from '@moonweaveai/orsus-typert-protocol'
import type { CaptureSnapshot, NativeMessageEpoch } from '@moonweaveai/orsus-experimental-messages/capture-types'
import { Page, type CaptureView } from './Page.tsx'
import type { QQActions } from './QQSection.tsx'
import type { DataActions } from './DataSection.tsx'
import { importArchive } from './import.ts'
import { downloads } from './download.ts'
import { en, zh, type Key } from './locales.ts'
import { registerWechat, wechatInject, wechatRemote } from './wechat/mount.ts'
import type { WechatLimits } from './wechat/controller.ts'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap { 'settings.messages': Key }
}

/**
 * Registers the page using an injected content-free observable, with no direct renderer access to Context.
 * @param ctx - browser plugin owner.
 * @param state - shared source health mirror.
 * @param sync - Host-owned historical sweep request.
 */
export function registerPage(
  ctx: Context, state: ReturnType<typeof createSnapshotStore<CaptureView>>, sync: (source: string, epoch: NativeMessageEpoch, action?: 'cancel') => Promise<void>, qq: QQActions, data: DataActions, authorization: { storage: (home: string, sha256: string) => Promise<void>; source: (source: string, epoch: NativeMessageEpoch) => Promise<void> },
): void {
  ctx.effect(() => ctx.locale.register('settings.messages', { en, zh }))
  ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
    name: 'plugins.row.config', key: '@moonweaveai/orsus-experimental-messages-profile#messages', locale: 'settings.messages',
    inject: () => ({ hooks: { capture: state }, sync, qq, data,
      authorizeCredentials: authorization.storage, authorizeSource: authorization.source }),
  }, Page))
}

/**
 * Mounts the optional message Remote namespace and joins both stream and page cleanup.
 * @param ctx - browser contribution owner.
 * @param contribution - generated Remote methods.
 * @param limits - WeChat page sizes and timing.
 * @returns disposer awaiting stream, UI, and Remote withdrawal.
 */
export async function mountMessages(
  ctx: Context, contribution: TypertRemoteContribution, limits: WechatLimits,
): Promise<() => Promise<void>> {
  const disposeRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.messages', 'slots', 'locale'], (child) => {
    const state = createSnapshotStore<CaptureView>({ snapshot: null, connected: false })
    let disposed = false
    const stream = child.remote.$stream<CaptureSnapshot>({
      name: 'Message source health', open: signal => child.remote.messages.follow(signal),
      ended: () => new RemoteStreamCarrierError('Message health stream ended'),
      carrierFailed: () => { state.set({ ...state.getSnapshot(), connected: false }) },
    })
    const observing = (async () => {
      try { for await (const item of stream) { state.set({ snapshot: item.value, connected: true }); item.accept() } }
      catch { if (isActive()) state.set({ ...state.getSnapshot(), connected: false }) }
    })()
    function isActive(): boolean { return !disposed }
    child.effect(() => async () => { disposed = true; await stream.dispose(); await observing })
    const exporting = downloads<NativeMessageEpoch>(async function* (account, epoch, signal) {
      yield* child.remote.messages.exportMessages(account, epoch, signal)
    })
    child.effect(() => () => exporting.close())
    const importing = new AbortController()
    const imports = new Set<Promise<void>>()
    child.effect(() => async () => { importing.abort(); await Promise.allSettled(imports) })
    registerPage(child, state, async (source, epoch, action) => {
      const result = action === 'cancel' ? await child.remote.messages.cancelSync(source, epoch) : await child.remote.messages.sync(source, epoch)
      if (!result.ok) throw result.error
    }, {
      run: async (account, epoch, action) => {
        const result = await child.remote.messages.qq(account, epoch, action)
        if (!result.ok) throw result.error
      },
      prepareLocal: async (account, epoch) => {
        const result = await child.remote.messages.qq(account, epoch, 'prepare')
        if (!result.ok) throw result.error
        const value: unknown = JSON.parse(result.value)
        if (value === null || typeof value !== 'object'
          || !('executable' in value) || typeof value.executable !== 'string'
          || !('sha256' in value) || typeof value.sha256 !== 'string'
          || !('entry' in value) || typeof value.entry !== 'string'
          || !('entrySha256' in value) || typeof value.entrySha256 !== 'string'
          || !('stateDirectory' in value) || typeof value.stateDirectory !== 'string'
          || !('stopTimeoutMs' in value) || typeof value.stopTimeoutMs !== 'number') throw new Error('Invalid QQ launch settings')
        const mode = 'mode' in value ? value.mode : undefined
        if (mode !== undefined && mode !== 'managed' && mode !== 'application') throw new Error('Invalid QQ launch settings')
        return { executable: value.executable, sha256: value.sha256, entry: value.entry, entrySha256: value.entrySha256,
          stateDirectory: value.stateDirectory, stopTimeoutMs: value.stopTimeoutMs,
          ...(mode === undefined ? {} : { mode }) }
      },
      authorize: async (account, epoch, token) => {
        const result = await child.remote.messages.qqAuthorize(account, epoch, token)
        if (!result.ok) throw result.error
      },
    }, {
      export: (account, epoch) => exporting.run(account, epoch),
      import: (account, epoch, file) => {
        const task = importArchive(account, file, {
          begin: async (records) => {
            const result = await child.remote.messages.beginImport(account, records, epoch)
            if (!result.ok) throw result.error
            return result.value
          },
          append: async (job, lines) => {
            const result = await child.remote.messages.appendImport(job, lines, epoch)
            if (!result.ok) throw result.error
          },
          finish: async (job) => {
            const result = await child.remote.messages.finishImport(account, job, epoch)
            if (!result.ok) throw result.error
          },
          cancel: async (job) => {
            const result = await child.remote.messages.cancelImport(job, epoch)
            if (!result.ok) throw result.error
          },
        }, importing.signal)
        imports.add(task)
        void task.then(() => imports.delete(task), () => imports.delete(task))
        return task
      },
      delete: async (account, epoch) => {
        const result = await child.remote.messages.deleteMessages(account, account, epoch)
        if (!result.ok) throw result.error
      },
    }, {
      storage: async (home, sha256) => {
        const result = await child.remote.messages.authorizeCredentials(home, sha256)
        if (!result.ok) throw result.error
      },
      source: async (source, epoch) => {
        const result = await child.remote.messages.authorizeSource(source, epoch)
        if (!result.ok) throw result.error
      },
    })
  })
  const wechat = ctx.inject(wechatInject, (child) => { registerWechat(child, wechatRemote(child), limits) })
  const dispose = async (): Promise<void> => { await wechat.dispose(); await ui.dispose(); await disposeRemote() }
  try { await ui; await wechat } catch (error) { await dispose(); throw error }
  return dispose
}
