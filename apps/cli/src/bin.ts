#!/usr/bin/env node
/**
 * Command-line entry for orsus.
 * @module @moonweaveai/orsus/bin
 */

/* v8 ignore file -- built-bin acceptance exercises this self-executing dispatch. */

import { DotenvBootstrapError, getOrsusRuntimeVersion, StartupError } from '@moonweaveai/orsus-app-boot'
import { resolveOrsusHome } from '@moonweaveai/orsus-home-paths'
import { parseOrsusArgs } from './args.ts'
import { enableOrsusCompileCache } from './compile-cache.ts'
import { reportStartupFailure } from './startup-diagnostics.ts'
import type { RunProfileOptions } from './profile-boot.ts'

/** Installation-owned dependencies supplied by a packaged CLI launcher. */
export type RunCliOptions = Pick<RunProfileOptions, 'packageManager'> & {
  /** Permit plugin commands for Desktop's existing profile; reserved for its installed carrier. */
  manageDesktopProfile?: boolean
}

/**
 * Run the public orsus command-line interface.
 * @param options - Package runtime and Desktop profile access supplied by the installation.
 * @returns a promise that settles when the selected command mode finishes.
 */
export async function runCli(options: RunCliOptions = {}): Promise<void> {
  const version = getOrsusRuntimeVersion()
  const { manageDesktopProfile, ...profileOptions } = options
  const invocation = parseOrsusArgs(process.argv.slice(2), version, manageDesktopProfile)

  switch (invocation.mode) {
    case 'profile': {
      // Before the dynamic import, so the profile's modules and plugins compile from the cache.
      enableOrsusCompileCache()
      const { loadProfileEnvironment, runProfile } = await import('./profile-boot.ts')
      try {
        await runProfile({
          environment: await loadProfileEnvironment('orsus'),
          profile: invocation.profile,
          fromDefaultProfile: invocation.fromDefaultProfile,
          patchFiles: invocation.patches,
          args: invocation.args,
          ...profileOptions,
        })
      } catch (error) {
        // A refused `.env` name is the person's to fix; a stack trace would hide the message that says how.
        if (error instanceof DotenvBootstrapError) {
          process.stderr.write(`${error.message}\n`)
          process.exit(1)
        }
        if (!(error instanceof StartupError)) throw error
        await reportStartupFailure(error, { home: resolveOrsusHome(), version, profile: invocation.profile })
        process.exit(1)
      }
      break
    }
    case 'plugin': {
      const { runPlugin } = await import('./plugin.ts')
      process.exit(await runPlugin(invocation.profile, invocation.args, options.packageManager))
      break
    }
    case 'dump-config': {
      const { runDumpConfig } = await import('./dump-config.ts')
      runDumpConfig(
        invocation.profile,
        invocation.defaultOnly,
        invocation.patches,
        invocation.fromDefaultProfile,
      )
      break
    }
    case 'dump-config-schema': {
      const { runDumpConfigSchema } = await import('./dump-config-schema.ts')
      await runDumpConfigSchema(invocation.profile, invocation.patches, invocation.fromDefaultProfile)
      break
    }
    default:
      invocation satisfies never
      throw new Error(`orsus: unhandled invocation mode ${JSON.stringify(invocation)}`)
  }
}

if (import.meta.main) {
  await runCli()
}
