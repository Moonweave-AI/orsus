/** Managed Chromium profile policy: no saved cards, payment addresses, or passwords. @module */

import type { SubprocessRuntime } from '@moonweaveai/dsh-subprocess'
import { BrowserEnvironmentError } from './errors.ts'

/**
 * Chromium enterprise policies written before every browser start. They are a security invariant, not a tunable:
 * the Agent never saves or autofills the owner's passwords, cards, or payment addresses.
 */
export const PROFILE_POLICY: Readonly<Record<string, boolean | number>> = Object.freeze({
  PasswordManagerEnabled: false,
  AutofillCreditCardEnabled: false,
  AutofillAddressEnabled: false,
  PaymentMethodQueryEnabled: false,
  BrowserSignin: 0,
  SyncDisabled: true,
})

/** Shell program that writes stdin to `$1/$2` after creating `$1`; arguments are never interpolated. */
const WRITE_SCRIPT = 'mkdir -p "$1" && cat > "$1/$2"'

/**
 * Write the profile policy file inside the environment.
 * @param runtime - process service of the environment.
 * @param cwd - working directory inside the environment.
 * @param policyDir - managed-policy directory inside the environment.
 * @param fileName - policy file name.
 * @param graceMs - termination grace of the writer process.
 * @param signal - cancels the write.
 * @returns resolution once the file is in place.
 * @throws BrowserEnvironmentError `BROWSER_ENV_POLICY` when the directory is not writable or the writer cannot run.
 */
export async function installProfilePolicy(
  runtime: SubprocessRuntime,
  cwd: string,
  policyDir: string,
  fileName: string,
  graceMs: number,
  signal: AbortSignal,
): Promise<void> {
  const failure = (detail: string, cause?: unknown): BrowserEnvironmentError => new BrowserEnvironmentError(
    `The browser profile policy could not be written to ${policyDir}/${fileName} inside the environment (${detail}); `
      + 'the image must make that directory writable by the environment user.',
    'BROWSER_ENV_POLICY',
    cause === undefined ? undefined : { cause },
  )
  const handle = runtime.spawn({
    argv: ['sh', '-c', WRITE_SCRIPT, 'sh', policyDir, fileName],
    cwd, env: {}, graceMs, signal,
    stdio: { stdin: { data: `${JSON.stringify(PROFILE_POLICY, undefined, 2)}\n` }, stdout: 'pipe', stderr: 'pipe' },
  })
  let diagnostic = ''
  handle.stderr?.on('data', (chunk: Buffer) => { diagnostic = (diagnostic + chunk.toString('utf8')).slice(0, 200) })
  handle.stdout?.resume()
  let outcome
  try {
    outcome = await handle.done
  } catch (error) {
    throw failure('writer did not finish', error)
  }
  if (outcome.exitCode !== 0) throw failure([`exit code ${String(outcome.exitCode)}`, diagnostic.trim()].filter(part => part !== '').join(': '))
}
