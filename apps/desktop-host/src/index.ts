/** Launch the Desktop profile through the Web application and report its URL to Electron. */

import { delimiter, join } from 'node:path'
import { inspect } from 'node:util'
import { DotenvBootstrapError, loadProfileDirectory, reportSkippedBundles, startupProblemOf } from '@moonweaveai/orsus-app-boot'
import { enableOrsusCompileCache } from '@moonweaveai/orsus/compile-cache'
import { loadProfileEnvironment, runProfile } from '@moonweaveai/orsus/profile-boot'
import type {} from '@moonweaveai/orsus-client-connection'
import type {} from '@moonweaveai/orsus-host-webserver'
import type {} from '@moonweaveai/orsus-account'
import { DESKTOP_FEED_IPC_ARGUMENT } from '@moonweaveai/orsus-feed-collector/desktop-provider'
import { resolveOrsusHome } from '@moonweaveai/orsus-home-paths'
import * as desktopFeeds from './feeds.ts'
import * as desktopOffice from './office.ts'

import { installDesktopUpdateTaskControl } from './update-tasks.ts'
import { installDesktopUpdateStatusEndpoint } from './update-status.ts'
import { installDesktopQuitInspection } from './quit-inspection.ts'
import { installPlatformSessionPublisher } from './platform-session.ts'
import { installOfficeEngineResolution } from './office-engine.ts'

/** Maximum grace after losing the Electron IPC channel, including pending profile startup. */
const PARENT_DISCONNECT_GRACE_MS = 5_000

async function main(): Promise<void> {
  // The plugins the profile loads below compile from the cache on a later start.
  enableOrsusCompileCache()
  const feedChannel = process.argv.at(-1) === DESKTOP_FEED_IPC_ARGUMENT
  const args = process.argv.slice(2, feedChannel ? -1 : undefined)
  const runtimeDir = args[0] as string
  const projectDir = args[1] as string
  installOfficeEngineResolution(runtimeDir)
  const installAnchor = join(runtimeDir, 'node_modules', '@moonweaveai', 'orsus', 'package.json')
  const profile = loadProfileDirectory('orsus', projectDir, installAnchor)
  reportSkippedBundles('orsus', profile)
  const application = loadProfileEnvironment('orsus').then(environment => runProfile({
    environment,
    profile: 'desktop',
    resolvedProfile: { profile, installAnchor },
    patchFiles: [],
    args: ['--no-open', '--host', '127.0.0.1', '--port', '0'],
    ...(args[3] === undefined ? {} : {
      packageManager: {
        command: process.execPath,
        args: ['--expose-internals', args[3]],
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          ORSUS_DESKTOP_NODE_EXECUTABLE: process.execPath,
          PATH: `${args[4] ?? ''}${delimiter}${process.env.PATH ?? ''}`,
        },
      },
    }),
  }))
  let stopping: Promise<void> | undefined
  const isStopping = (): boolean => stopping !== undefined
  const control: {
    bootInjections?: () => readonly unknown[]
    updateTasks?: ReturnType<typeof installDesktopUpdateTaskControl>
    quitInspection?: ReturnType<typeof installDesktopQuitInspection>
  } = {}
  const send = (message: object): Promise<void> => new Promise((resolve, reject) => {
    if (!process.connected || process.send === undefined) { resolve(); return }
    process.send(message, (error) => { if (error === null) resolve(); else reject(error) })
  })
  const dispose = (exitCode: number): Promise<void> => stopping ??= (async () => {
    const running = await application
    await running.shutdown.shutdown(exitCode)
  })()
  const disconnect = (): void => {
    if (!process.connected) return
    process.off('disconnect', onParentDisconnect)
    process.disconnect()
  }
  const stop = async (): Promise<void> => {
    if (isStopping()) return
    await dispose(0)
    await send({ type: 'shutdown-complete' })
    disconnect()
  }
  function onParentDisconnect(): void {
    const deadline = setTimeout(() => {
      console.error('desktop host: shutdown did not finish after Electron disconnected')
      process.exit(1)
    }, PARENT_DISCONNECT_GRACE_MS)
    // Profile disposal can finish while referenced handles still keep Node alive.
    void dispose(1).then(() => {
      clearTimeout(deadline)
      process.exit(0)
    }, (error: unknown) => {
      clearTimeout(deadline)
      console.error('desktop host: shutdown failed after Electron disconnected', error)
      process.exit(1)
    })
  }
  process.on('message', (message: unknown) => {
    if (typeof message !== 'object' || message === null || !('type' in message)) return
    if (message.type === 'shutdown') {
      void stop().catch(async (error: unknown) => {
        if (process.connected) {
          await reportFatal(error)
          disconnect()
        }
      })
      return
    }
    if (message.type === 'boot-injections') {
      if (!('requestId' in message) || !Number.isSafeInteger(message.requestId)) return
      const reply = { type: 'boot-injections', requestId: message.requestId }
      void (async () => {
        let injections: readonly unknown[]
        try {
          if (stopping !== undefined || control.bootInjections === undefined) throw new Error('desktop web: Host is unavailable')
          injections = control.bootInjections()
        } catch (error) {
          await send({ ...reply, injections: [], error: error instanceof Error ? error.message : String(error) })
          return
        }
        await send({ ...reply, injections })
      })().catch((error: unknown) => { console.error(error) })
      return
    }
    if (message.type === 'quit-inspection') {
      if (!('requestId' in message) || !Number.isSafeInteger(message.requestId)) return
      const requestId = message.requestId
      void (async () => {
        try {
          if (stopping !== undefined || control.quitInspection === undefined) throw new Error('desktop quit: Host is unavailable')
          const inspection = await control.quitInspection()
          await send({ type: 'quit-inspection', requestId, ...inspection })
        } catch (error) {
          // The shell treats an unknown state as interruptible work and asks before quitting.
          await send({ type: 'quit-inspection', requestId, activeTasks: true, scheduledTasks: false,
            error: error instanceof Error ? error.message : String(error) })
        }
      })().catch((error: unknown) => { console.error(error) })
      return
    }
    if (message.type !== 'update-tasks' || !('requestId' in message) || !Number.isSafeInteger(message.requestId)
      || !('action' in message) || !['inspect', 'lock', 'unlock'].includes(String(message.action))) return
    void (async () => {
      try {
        if (stopping !== undefined || control.updateTasks === undefined) throw new Error('desktop update: Host is unavailable')
        const active = await control.updateTasks(message.action as 'inspect' | 'lock' | 'unlock')
        await send({ type: 'update-tasks', requestId: message.requestId, active })
      } catch (error) {
        await send({ type: 'update-tasks', requestId: message.requestId, active: true,
          error: error instanceof Error ? error.message : String(error) })
      }
    })().catch((error: unknown) => { console.error(error) })
  })
  process.once('disconnect', onParentDisconnect)
  // Node retains process.send after IPC closes during module loading.
  if (process.send !== undefined && !process.connected) {
    process.off('disconnect', onParentDisconnect)
    onParentDisconnect()
  }
  try {
    const { ctx } = await application
    if (isStopping()) return
    if (feedChannel) {
      try {
        await ctx.plugin(desktopFeeds)
      } catch (error) {
        if (!isStopping()) throw error
        return
      }
    }
    if (isStopping()) return
    control.bootInjections = () => ctx.webServer.collectIndexInjections()
    control.updateTasks = installDesktopUpdateTaskControl(ctx)
    control.quitInspection = installDesktopQuitInspection(ctx)
    installDesktopUpdateStatusEndpoint(ctx)
    await ctx.plugin(desktopOffice, {
      runtimeDir,
      source: args[2] ?? join(runtimeDir, '..', 'runtime', 'primary-runtime'),
      root: join(resolveOrsusHome(), 'orsus-runtimes', 'orsus-primary-runtime'),
    })
    if (isStopping()) return
    installPlatformSessionPublisher(ctx, (session) => {
      if (process.connected) process.send?.({ type: 'platform-session', session })
    })
    const url = ctx.connection.authenticatedUrl(`${ctx.webServer.protocol}//127.0.0.1:${String(ctx.webServer.port)}`)
    if (process.connected) process.send?.({
      type: 'ready', url, injections: ctx.webServer.collectIndexInjections(),
      ...(feedChannel ? { feedChannel: true } : {}),
    }, (error) => { if (error !== null) console.error(error) })
  } catch (error) {
    if (isStopping() && !process.connected) return
    await reportFatal(error)
    const deadline = setTimeout(() => { process.exit(1) }, PARENT_DISCONNECT_GRACE_MS)
    deadline.unref()
    await dispose(1).catch(() => {
      // Profile startup may have rejected before runProfile returned a shutdown handle.
    })
    clearTimeout(deadline)
    disconnect()
  }
}

/** Upper bound of the startup diagnostic carried over IPC; the head holds the message and stack. */
const MAX_FATAL_DIAGNOSTIC_CHARS = 64 * 1024

async function reportFatal(error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error)
  // Include the inspected error in IPC because the shell reports the first failure it receives.
  // A refused `.env` name is the person's to fix; its message says how, and a stack trace would hide it.
  const report = error instanceof DotenvBootstrapError ? message : error
  const diagnostic = (typeof report === 'string' ? report : inspect(report, { depth: 4, maxArrayLength: 50 }))
    .slice(0, MAX_FATAL_DIAGNOSTIC_CHARS)
  const problem = startupProblemOf(error)
  if (process.connected && process.send !== undefined) {
    await new Promise<void>((resolve) => {
      process.send?.({ type: 'fatal', message, diagnostic, ...(problem === undefined ? {} : { problem }) }, (sendError) => {
        if (sendError !== null) console.error(sendError)
        resolve()
      })
    })
  }
  console.error(report)
  process.exitCode = 1
}

if (import.meta.main) {
  main().catch(async (error: unknown) => {
    await reportFatal(error)
    if (process.connected) process.disconnect()
  })
}
