/** The secret with which programs outside Orsus start the automations of one Space. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { CredentialProvider } from '@moonweaveai/orsus-credentials'
import { AutomationForbidden, AutomationInvalid } from './errors.ts'

/** Credential scope of the stored secrets. */
const SCOPE = 'automations'
/** Prefix of a created secret. The Space is part of it, so a request needs to name no Space. */
const PREFIX = 'orsus-hook'

/** What the secrets need from the Host. */
export interface HookSecretPorts {
  /** Secrets written in the configuration. They are read before the stored ones and never replaced. */
  readonly configured: readonly { readonly space: string; readonly secret: string }[]
  /** The credential store, or undefined while none is loaded. */
  readonly credentials: () => Pick<CredentialProvider, 'readRecord' | 'modifyRecord'> | undefined
  /** Every Space of this Host. */
  readonly spaces: () => readonly string[]
  /** The role of an active person of a Space. */
  readonly role: (space: string, principal: string) => string | undefined
}

/** Creates and checks the secrets of incoming requests. */
export interface HookSecrets {
  /**
   * Create the secret of a Space, or replace it.
   * @param space - the Space whose rules a caller may start.
   * @param principal - the member who asks. Replacing needs a manager, because the callers of every rule lose access.
   * @param renew - replace a stored secret.
   * @returns the secret when this call created it; nothing when one was there already.
   * @throws {AutomationForbidden} for a viewer, a stranger, or a member who replaces.
   * @throws {AutomationInvalid} when no credential store is loaded.
   */
  prepare(space: string, principal: string, renew: boolean): Promise<string | undefined>
  /**
   * Find the Space a secret belongs to.
   * @param given - the secret a request carries.
   * @returns the Space, or undefined for an unknown secret.
   */
  spaceOf(given: string | undefined): Promise<string | undefined>
  /**
   * Find the Space whose secret signed a OneBot message.
   * @param signature - the `X-Signature` header, `sha1=` and the hexadecimal HMAC of the body.
   * @param body - the raw body.
   * @returns the Space, or undefined when no secret made the signature.
   */
  signedBy(signature: string, body: string): Promise<string | undefined>
}

const digest = (value: string): Buffer => createHash('sha256').update(value).digest()
const equal = (left: string, right: string): boolean => timingSafeEqual(digest(left), digest(right))

/** The Space written in a created secret. */
function spaceIn(secret: string): string | undefined {
  const [prefix, space, random, ...rest] = secret.split('.')
  if (prefix !== PREFIX || space === undefined || space === '' || random === undefined || rest.length > 0) return undefined
  return Buffer.from(space, 'base64url').toString('utf8')
}

/**
 * Bind the secrets to the credential store.
 * @param ports - Host services and configured secrets.
 * @returns the secrets.
 */
export function createHookSecrets(ports: HookSecretPorts): HookSecrets {
  const key = async (space: string) => {
    const { credentialKey } = await import('@moonweaveai/orsus-credentials')
    return credentialKey(SCOPE, `hook-${digest(space).toString('hex').slice(0, 40)}`)
  }
  const stored = async (space: string): Promise<string | undefined> => {
    const record = await ports.credentials()?.readRecord(await key(space))
    const payload: unknown = record?.kind === 'grant' ? record.payload : undefined
    return typeof payload === 'object' && payload !== null && 'secret' in payload && typeof payload.secret === 'string' ? payload.secret : undefined
  }
  return {
    async prepare(space, principal, renew) {
      const role = ports.role(space, principal)
      if (role === undefined || role === 'viewer' || role === 'guest') throw new AutomationForbidden(principal, 'only a member may create the webhook secret')
      if (renew && role !== 'owner' && role !== 'admin') throw new AutomationForbidden(principal, 'only a manager of the Space may replace the webhook secret')
      const credentials = ports.credentials()
      if (credentials === undefined) throw new AutomationInvalid('no credential store is loaded, so a webhook secret cannot be kept')
      let created: string | undefined
      await credentials.modifyRecord(await key(space), (current) => {
        if (current !== undefined && !renew) return Promise.resolve(current)
        created = `${PREFIX}.${Buffer.from(space, 'utf8').toString('base64url')}.${randomBytes(32).toString('base64url')}`
        return Promise.resolve({ kind: 'grant', payload: { secret: created } })
      })
      return created
    },
    async spaceOf(given) {
      if (given === undefined || given === '') return undefined
      let space: string | undefined
      for (const entry of ports.configured) if (equal(entry.secret, given)) space = entry.space
      if (space !== undefined) return space
      const named = spaceIn(given)
      if (named === undefined) return undefined
      const secret = await stored(named)
      return secret !== undefined && equal(secret, given) ? named : undefined
    },
    async signedBy(signature, body) {
      const given = signature.toLowerCase()
      const signs = (secret: string): boolean => equal(`sha1=${createHmac('sha1', secret).update(body, 'utf8').digest('hex')}`, given)
      let signer = ports.configured.filter(entry => signs(entry.secret)).at(-1)?.space
      for (const space of ports.spaces()) {
        const secret = await stored(space)
        if (secret !== undefined && signs(secret)) signer ??= space
      }
      return signer
    },
  }
}
