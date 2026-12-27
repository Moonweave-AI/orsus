/** Substitute profile startup and disposal while running the real Host IPC entry. */

import { appendFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { MessageChannel } from 'node:worker_threads'

const root = process.argv[2]
const behavior = process.env.ORSUS_TEST_DESKTOP_SHUTDOWN
const record = event => appendFileSync(join(root, 'shutdown.log'), `${event}\n`)
const substitutes = new Set([
  '@moonweaveai/orsus-app-boot',
  '@moonweaveai/orsus/compile-cache',
  '@moonweaveai/orsus/profile-boot',
  '@moonweaveai/orsus-home-paths',
  '@moonweaveai/orsus-feed-collector/desktop-provider',
  '@moonweaveai/orsus-skill-office',
  '@moonweaveai/orsus-tool-workspace-dependencies',
])

registerHooks({ resolve(specifier, context, next) {
  if (substitutes.has(specifier)) return { url: import.meta.url, shortCircuit: true }
  return next(specifier, context)
} })

export const DESKTOP_FEED_IPC_ARGUMENT = '--fixture-feed-ipc'
export const isDesktopFeedCatalog = undefined
export const isDesktopFeedReadResult = undefined
export const isDoubanNativeAuthorizationUrl = undefined
export const parseDesktopFeedReply = undefined
export const parseDoubanNativeCallback = undefined
export const loadProfileDirectory = () => ({})
export const reportSkippedBundles = () => {}
export const enableOrsusCompileCache = () => record('compile cache')
export const resolveOrsusHome = () => root
export class DotenvBootstrapError extends Error {}
export const startupProblemOf = () => undefined

export async function loadProfileEnvironment() {
  if (behavior === 'refused-env') throw new DotenvBootstrapError('orsus: /project/.env sets "BROWSER"')
  if (behavior === 'startup-hangs') {
    record('startup')
    process.send({ type: 'starting' })
    await new Promise(() => {})
  }
  return {}
}

export async function runProfile() {
  if (behavior === 'handle-remains') {
    const { port1, port2 } = new MessageChannel()
    port1.ref()
    process.once('exit', () => { port1.close(); port2.close() })
  }
  process.once('beforeExit', () => record('natural exit'))
  return {
    ctx: {
      plugin: async () => {},
      effect: () => {},
      on: () => {},
      inject: () => {},
      connection: { authenticatedUrl: url => url },
      webServer: { protocol: 'http:', port: 80, collectIndexInjections: () => [] },
    },
    shutdown: { async shutdown(code) {
      record('dispose')
      if (behavior === 'disposal-hangs') await new Promise(() => {})
      await setImmediate()
      record('disposed')
      process.exitCode = code
    } },
  }
}
