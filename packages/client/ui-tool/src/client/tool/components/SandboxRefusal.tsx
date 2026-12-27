/** Explains a workspace-sandbox refusal and lets a person add the refused folder. */

import { useState } from 'react'
import { Button, RiskConfirmation } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import css from './SandboxRefusal.module.css'

/** Why the Host did not record a folder; `failed` covers a transport or Host failure. */
export type FolderRefusal = 'not-a-directory' | 'too-broad' | 'protected' | 'already-writable' | 'unavailable' | 'failed'

/** Records a folder a person confirmed; resolves to null, or to why the Host refused it. */
export type AllowFolder = (path: string) => Promise<FolderRefusal | null>

/** Properties of one refusal explanation. */
export type SandboxRefusalProps = PropsLocale<'conversation'> & {
  /** Refused folder, as the command wrote it. */
  readonly folder: string
  /** Canonical folders already added, or null where the Session cannot gain one. */
  readonly added: readonly string[] | null
  /** Absent where the composition cannot record a folder. */
  readonly allow: AllowFolder | undefined
}

/** Tell whether a recorded canonical path is the folder a command named with `~/` or below a macOS `/private` alias. */
function namesFolder(path: string, folder: string): boolean {
  const isWindows = /^[A-Za-z]:[\\/]|^\\\\/.test(path) || /^[A-Za-z]:[\\/]|^\\\\/.test(folder) || path.includes('\\') || folder.includes('\\')
  const normalize = (raw: string): string => {
    const slashed = raw.replace(/[/\\]+/g, '/').replace(/\/+$/, '') || '/'
    return isWindows ? slashed.toLowerCase() : slashed
  }
  const canonical = normalize(path)
  const requested = normalize(folder)
  if (canonical === requested || (!isWindows && canonical === `/private${requested}`)) return true
  const home = (isWindows
    ? /^[a-z]:\/users\/[^/]+(?=\/)/
    : /^(?:\/Users\/[^/]+|\/home\/[^/]+|\/root)(?=\/)/
  ).exec(canonical)?.[0]
  return requested.startsWith('~/') && home !== undefined && canonical.slice(home.length) === requested.slice(1)
}

/**
 * Render the refusal and, after a confirmation, add the folder.
 * @param props - the folder, the folders already added, the write operation, and locale.
 * @returns the explanation with its action.
 */
export function SandboxRefusal({ folder, added, allow, t }: SandboxRefusalProps) {
  const [confirming, setConfirming] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const [outcome, setOutcome] = useState<'idle' | 'saving' | 'added' | FolderRefusal>('idle')
  const done = outcome === 'added' || added?.some(path => namesFolder(path, folder)) === true
  const refusal = added === null ? 'unavailable' : outcome === 'idle' || outcome === 'saving' || outcome === 'added' ? undefined : outcome
  const close = (): void => { setConfirming(false); setAcknowledged(false) }
  return (
    <div className={css.refusal}>
      <div className={css.reason}>{t('sandbox.refused', { folder })}</div>
      {done
        ? <div className={css.status} role="status">{t('sandbox.added', { folder })}</div>
        : allow !== undefined && added !== null && (
          <div className={css.action}>
            <Button size="xs" variant="secondary" disabled={outcome === 'saving'} onClick={() => { setConfirming(true) }}>
              {t('sandbox.request', { folder })}
            </Button>
          </div>
        )}
      {refusal !== undefined && !done && (
        <div className={css.status} role="alert">{t(`sandbox.refusal.${refusal}`, { folder })}</div>
      )}
      <RiskConfirmation
        open={confirming}
        title={t('sandbox.confirmTitle', { folder })}
        description={t('sandbox.confirmBody')}
        acknowledgeLabel={t('sandbox.acknowledge')}
        cancelLabel={t('sandbox.cancel')}
        closeLabel={t('sandbox.cancel')}
        confirmLabel={t('sandbox.confirm')}
        acknowledged={acknowledged}
        onAcknowledgedChange={setAcknowledged}
        onCancel={close}
        onConfirm={() => {
          close()
          setOutcome('saving')
          void allow?.(folder).then((refused) => { setOutcome(refused ?? 'added') }, () => { setOutcome('failed') })
        }}
      />
    </div>
  )
}
