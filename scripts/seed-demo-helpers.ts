/** Shared argument parsing and test helpers for demo seed scripts. */

import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

/** Parsed arguments for a Space-backed demo seed script. */
export interface DemoSeedArgs {
  readonly home: string
  readonly password: string
  readonly owner: string
}

/**
 * Parse `--home`, `--password`, and optional `--owner`, refusing the default `~/.dsh` or `DSH_HOME`,
 * and ensure `<home>/storages` exists.
 * @param scriptName - script identifier shown in usage errors.
 * @returns resolved home path, owner password, and owner display name.
 */
export async function parseDemoSeedArgs(scriptName: string): Promise<DemoSeedArgs> {
  const { values } = parseArgs({
    options: {
      home: { type: 'string' },
      password: { type: 'string' },
      owner: { type: 'string', default: 'Chika Komari' },
    },
  })
  if (values.home === undefined || values.password === undefined) {
    throw new Error(`usage: ${scriptName} --home <empty directory> --password <owner password>`)
  }
  const home = resolve(values.home)
  const defaults = new Set([
    resolve(homedir(), '.cantilune'),
    resolve(homedir(), '.dsh'),
    ...process.env.CANTILUNE_HOME === undefined ? [] : [resolve(process.env.CANTILUNE_HOME)],
    ...process.env.DSH_HOME === undefined ? [] : [resolve(process.env.DSH_HOME)],
  ])
  if (defaults.has(home)) throw new Error(`refusing to seed the default home ${home}; pass an isolated directory`)
  await mkdir(join(home, 'storages'), { recursive: true })
  return { home, password: values.password, owner: values.owner }
}
