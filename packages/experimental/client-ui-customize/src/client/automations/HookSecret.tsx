/** The address of an incoming webhook and the secret its caller must send. */
import { useState, type ReactNode } from 'react'
import { ErrorBar, Button, ConfirmDialog, writeClipboard } from '@moonweaveai/orsus-client-ui-primitives'
import type { Outcome } from '../controller.ts'
import type { CustomizeT } from '../locales.ts'
import css from '../Automations.module.css'

/** Props of {@link HookSecret}. */
export interface HookSecretProps {
  readonly t: CustomizeT
  /** Address the outside program calls. */
  readonly address: string
  /** How the caller sends the secret. */
  readonly hint: string
  readonly disabled: boolean
  /** Create the secret of the Space, or replace it. The outcome carries the secret only when it was created. */
  readonly onCreate: (renew: boolean) => Promise<Outcome>
}

/** One value with a button that copies it. */
function CopyLine({ t, label, value }: { readonly t: CustomizeT; readonly label: string; readonly value: string }): ReactNode {
  const [copied, setCopied] = useState(false)
  return (
    <div className={css.copyLine} role="group" aria-label={label}>
      <code>{value}</code>
      <Button size="xs" variant="ghost" aria-label={`${t('copy')}: ${label}`} onClick={() => { void writeClipboard(value).then(setCopied) }}>
        {copied ? t('copied') : t('copy')}
      </Button>
    </div>
  )
}

/**
 * Show the address and create the secret. The secret is shown once, because the server never gives it out again.
 * @param props - copy, the address, and the command.
 * @returns the block.
 */
export function HookSecret({ t, address, hint, disabled, onCreate }: HookSecretProps): ReactNode {
  const [secret, setSecret] = useState<string>()
  const [exists, setExists] = useState(false)
  const [busy, setBusy] = useState(false)
  const [replacing, setReplacing] = useState(false)
  const [failure, setFailure] = useState<string>()
  const create = (renew: boolean): void => {
    setBusy(true)
    setFailure(undefined)
    void onCreate(renew).then((outcome) => {
      setBusy(false)
      if (!outcome.ok) { setFailure(t(outcome.key)); return }
      const value: unknown = outcome.value
      const made = typeof value === 'object' && value !== null && 'secret' in value && typeof value.secret === 'string' ? value.secret : undefined
      setSecret(made)
      setExists(true)
    })
  }
  return (
    <div className={css.hookSecret}>
      <CopyLine t={t} label={t('au.hook.address')} value={address} />
      {secret !== undefined && <CopyLine t={t} label={t('au.hook.secret')} value={secret} />}
      <p className={css.note} role="status">
        {secret !== undefined ? t('au.hook.shownOnce') : exists ? t('au.hook.exists') : hint}
      </p>
      {failure !== undefined && <ErrorBar onDismiss={() => { setFailure(undefined) }}>{failure}</ErrorBar>}
      {secret === undefined && (
        <div>
          <Button size="sm" variant="secondary" disabled={disabled} loading={busy} onClick={() => { if (exists) setReplacing(true); else create(false) }}>
            {exists ? t('au.hook.replace') : t('au.hook.create')}
          </Button>
        </div>
      )}
      {replacing && (
        <ConfirmDialog soft title={t('au.hook.replaceTitle')} confirmLabel={t('au.hook.replace')} cancelLabel={t('cancel')} closeLabel={t('close')}
          onClose={() => { setReplacing(false) }} onConfirm={() => { setReplacing(false); create(true) }}>
          {t('au.hook.replaceBody')}
        </ConfirmDialog>
      )}
    </div>
  )
}
