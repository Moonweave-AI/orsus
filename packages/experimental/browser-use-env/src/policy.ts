/** Managed Chromium profile policy: no saved cards, payment addresses, or passwords. @module */

import type { SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import { BrowserEnvironmentError } from './errors.ts'

/** Managed policy directory loaded by the Chromium distribution in env-gui. */
export const CHROMIUM_MANAGED_POLICY_DIR = '/etc/chromium/policies/managed'

/**
 * Chromium enterprise policies every browser start requires in the managed policy directory. They are a security
 * invariant, not a tunable: the Agent never saves or autofills the owner's passwords, cards, or payment addresses.
 */
export const PROFILE_POLICY: Readonly<Record<string, boolean | number>> = Object.freeze({
  PasswordManagerEnabled: false,
  AutofillCreditCardEnabled: false,
  AutofillAddressEnabled: false,
  PaymentMethodQueryEnabled: false,
  BrowserSignin: 0,
  SyncDisabled: true,
})

/** Largest policy file read back, in bytes; the managed policy is a few hundred bytes. */
const MAX_POLICY_BYTES = 64 * 1024

/**
 * Validate a parsed Chromium managed policy document against {@link PROFILE_POLICY}.
 * @param parsed - decoded JSON value read from the managed policy file.
 * @returns required policy keys that are absent or do not match the mandatory security value.
 */
export function validateProfilePolicy(parsed: unknown): readonly string[] {
  const found = typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
  return Object.entries(PROFILE_POLICY).filter(([key, value]) => found[key] !== value).map(([key]) => key)
}

/**
 * Check that the environment carries the managed profile policy. The runtime never writes it: a file the Agent's own
 * processes could rewrite would not be a control, so the image supplies it root-owned on a read-only root.
 * @param runtime - process service of the environment.
 * @param cwd - working directory inside the environment.
 * @param fileName - policy file name.
 * @param graceMs - termination grace of the reader process.
 * @param signal - cancels the read.
 * @returns resolution once the file holds every {@link PROFILE_POLICY} value.
 * @throws BrowserEnvironmentError `BROWSER_ENV_POLICY` when the file is missing, unreadable, malformed, or weaker than required.
 */
export async function verifyProfilePolicy(
  runtime: SubprocessRuntime,
  cwd: string,
  fileName: string,
  graceMs: number,
  signal: AbortSignal,
): Promise<void> {
  const path = `${CHROMIUM_MANAGED_POLICY_DIR}/${fileName}`
  const failure = (detail: string, cause?: unknown): BrowserEnvironmentError => new BrowserEnvironmentError(
    `The browser profile policy ${path} inside the environment is not usable (${detail}); `
      + 'the image must carry it, owned by root and not writable by the environment user.',
    'BROWSER_ENV_POLICY',
    cause === undefined ? undefined : { cause },
  )
  const handle = runtime.spawn({
    argv: ['cat', path],
    cwd, env: {}, graceMs, signal,
    stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
  })
  let content = ''
  let diagnostic = ''
  handle.stdout?.on('data', (chunk: Buffer) => { if (content.length < MAX_POLICY_BYTES) content += chunk.toString('utf8') })
  handle.stderr?.on('data', (chunk: Buffer) => { diagnostic = (diagnostic + chunk.toString('utf8')).slice(0, 200) })
  let outcome
  try {
    outcome = await handle.done
  } catch (error) {
    throw failure('the reader did not finish', error)
  }
  if (outcome.exitCode !== 0) throw failure([`exit code ${String(outcome.exitCode)}`, diagnostic.trim()].filter(part => part !== '').join(': '))
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch (error) {
    throw failure('not valid JSON', error)
  }
  const missing = validateProfilePolicy(parsed)
  if (missing.length > 0) throw failure(`${missing.join(', ')} not set as required`)
}
