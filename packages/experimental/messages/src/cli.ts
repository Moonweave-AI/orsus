/**
 * Legacy synthetic protocol fixture used by tests.
 * Deployed message services run the Rust executable.
 */

import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { runFrames } from './framing.ts'
import { MessageError } from './errors.ts'
import { MessageService } from './service.ts'
import { MessageStore } from './store.ts'

/**
 * Whether this module was started as the process entry.
 * @param argv1 - the invoked script path.
 * @param filename - this file's path.
 * @returns true when the paths name the same file.
 */
export function isServiceEntrypoint(argv1: string | undefined, filename: string): boolean {
  if (argv1 === undefined || argv1.length === 0) return false
  try {
    return realpathSync(argv1) === realpathSync(filename)
  } catch {
    return false
  }
}

/**
 * Serve JSON-RPC on stdio until the input closes.
 * @param env - process environment. `ORSUS_MESSAGES_HOME` and `ORSUS_MESSAGES_ACCOUNTS` are required.
 * @param input - request frames.
 * @param output - response frames.
 */
export async function main(
  env: NodeJS.ProcessEnv,
  input: AsyncIterable<Buffer | string>,
  output: { write(chunk: Buffer): unknown },
): Promise<void> {
  const home = env.ORSUS_MESSAGES_HOME
  if (home === undefined || home.length === 0) throw new MessageError('invalid_argument', 'ORSUS_MESSAGES_HOME is required.')
  const accountIds = (env.ORSUS_MESSAGES_ACCOUNTS ?? '').split(',').filter(accountId => accountId.length > 0)
  const service = new MessageService(MessageStore.open(join(home, 'messages.sqlite')), { accountIds })
  try {
    await runFrames(input, output, (message) => {
      const record = message as { method?: string; params?: Record<string, unknown> }
      return service.call({
        method: record.method ?? '',
        params: record.params ?? {},
        role: 'control',
      })
    })
  } finally {
    service.close()
  }
}
