/**
 * Readiness check of the WeCom WeChat credentials: reports which referenced credentials are missing or malformed
 * without ever returning, logging, or throwing a credential value.
 * @module @moonweaveai/cantilune-experimental-channels/wecom-readiness
 */

import type { CredentialRef } from '@moonweaveai/cantilune-credentials'
import type { ResolvedWecomWechatConfig } from './config-platforms.ts'
import type { CredentialSource } from './platform-http.ts'
import { wecomAesKey } from './signatures.ts'

/** One credential that failed a format check. */
export interface WecomCredentialProblem {
  /** Credential reference name; never its value. */
  readonly name: string
  /** Fixed description of the expected format. */
  readonly expected: string
}

/** Result of {@link checkWecomReadiness}. */
export interface WecomReadiness {
  /** Whether every credential is present and well formed. */
  readonly ready: boolean
  /** Reference names that resolve to nothing. */
  readonly missing: readonly string[]
  /** Present credentials whose format is wrong. */
  readonly invalid: readonly WecomCredentialProblem[]
}

interface Rule {
  readonly name: CredentialRef
  readonly expected: string
  readonly valid: (value: string) => boolean
}

/**
 * Check that the credentials of an enabled WeCom WeChat adapter are present and well formed.
 * @param config - resolved adapter settings naming the credential references.
 * @param credentials - credential lookup; each value is read once and dropped.
 * @returns missing names and format problems; values are never part of the result.
 */
export async function checkWecomReadiness(config: ResolvedWecomWechatConfig, credentials: CredentialSource): Promise<WecomReadiness> {
  const rules: readonly Rule[] = [
    { name: config.corpIdCredential, expected: 'non-empty text without whitespace', valid: v => /^\S+$/.test(v) },
    { name: config.agentIdCredential, expected: 'decimal digits (the numeric agent id)', valid: v => /^[0-9]{1,12}$/.test(v) },
    { name: config.secretCredential, expected: 'non-empty text without whitespace', valid: v => /^\S+$/.test(v) },
    { name: config.tokenCredential, expected: '3 to 32 letters and digits', valid: v => /^[A-Za-z0-9]{3,32}$/.test(v) },
    {
      name: config.encodingAesKeyCredential,
      expected: '43 base64 characters that decode to a 32-byte key',
      valid: v => wecomAesKey(v)?.byteLength === 32,
    },
  ]
  const missing: string[] = []
  const invalid: WecomCredentialProblem[] = []
  for (const rule of rules) {
    const credential = await credentials.resolve(rule.name)
    if (credential === undefined) missing.push(rule.name)
    else if (!rule.valid(credential.value)) invalid.push({ name: rule.name, expected: rule.expected })
  }
  return { ready: missing.length === 0 && invalid.length === 0, missing, invalid }
}
