import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  Button, Input, Modal, IconCheckOutlineRegular, IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular, IconFolderOpenOutlineRegular, IconAgentPresetOutlineRegular, IconUsersOutlineRegular,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceCreationWizard.module.css'

/** Existing workspace destinations available after space creation. */
export type SpaceCreationDestination = 'home' | 'members' | 'agent' | 'mounts' | 'settings'

interface WizardProps {
  readonly t: SpaceTranslate
  readonly createSpace: (name: string) => Promise<boolean>
  readonly onFinish: (destination: SpaceCreationDestination) => void
  readonly onCancel?: () => void
  readonly onBusyChange?: (busy: boolean) => void
}

/**
 * Name and create a workspace, then open one of its existing setup screens.
 * @param props - translation, creation command, and navigation.
 * @returns the current creation step.
 */
export function SpaceCreationWizard({ t, createSpace, onFinish, onCancel, onBusyChange }: WizardProps): ReactNode {
  const heading = useId()
  const stepHeading = useRef<HTMLHeadingElement>(null)
  const [step, setStep] = useState<'name' | 'confirm' | 'done'>('name')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [failed, setFailed] = useState(false)
  const [touched, setTouched] = useState(false)
  const nameLength = Array.from(name.trim()).length
  const valid = nameLength >= 2 && nameLength <= 24
  const currentStep = step === 'name' ? 1 : step === 'confirm' ? 2 : 3
  useEffect(() => { if (step !== 'name') stepHeading.current?.focus() }, [step])

  async function advance(): Promise<void> {
    if (pending.current) return
    if (step === 'done') { onFinish('home'); return }
    if (!valid) { setTouched(true); return }
    if (step === 'name') { setStep('confirm'); return }
    pending.current = true
    setBusy(true)
    setFailed(false)
    onBusyChange?.(true)
    try {
      if (await createSpace(name.trim())) setStep('done')
      else setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
      pending.current = false
      onBusyChange?.(false)
    }
  }

  return (
    <form className={css.wizard} onSubmit={(event) => { event.preventDefault(); void advance() }} aria-labelledby={heading}>
      <div className={css.progress}>
        <span>{t('create.wizard.progress', { current: currentStep, total: 3 })}</span>
        <progress max={3} value={currentStep} aria-label={t('create.wizard.progressLabel')} />
      </div>
      <section className={css.body}>
        <div>
          <h2 id={heading} ref={stepHeading} tabIndex={-1}>{t(step === 'name' ? 'create.wizard.name' : step === 'confirm' ? 'create.wizard.confirm' : 'create.wizard.ready')}</h2>
          <p className={css.lead}>{t(step === 'name' ? 'create.wizard.lead' : step === 'confirm' ? 'create.wizard.confirmLead' : 'create.wizard.readyLead')}</p>
        </div>
        {step === 'name' && <label className={css.field}>
          <span>{t('create.placeholder')}</span>
          <Input data-modal-autofocus aria-label={t('create.placeholder')} placeholder={t('create.wizard.example')} value={name} aria-invalid={touched && !valid}
            onChange={(event) => { setName(event.target.value) }} />
          <span className={touched && !valid ? css.error : css.hint}>{t('create.wizard.nameHint')}</span>
        </label>}
        {step === 'confirm' && <p className={css.confirmedName}><IconFolderOpenOutlineRegular size={18} /><strong>{name.trim()}</strong></p>}
        {step === 'done' && <>
          <p className={css.confirmedName}><IconCheckOutlineRegular size={18} /><strong>{name.trim()}</strong></p>
          <div className={css.setup}>
            <Button variant="ghost" icon={<IconUsersOutlineRegular size={16} />} onClick={() => { onFinish('members') }}>{t('create.wizard.members')}</Button>
            <Button variant="ghost" icon={<IconFolderOpenOutlineRegular size={16} />} onClick={() => { onFinish('mounts') }}>{t('create.wizard.link')}</Button>
            <Button variant="ghost" icon={<IconAgentPresetOutlineRegular size={16} />} onClick={() => { onFinish('agent') }}>{t('create.wizard.agent')}</Button>
            <Button variant="ghost" onClick={() => { onFinish('settings') }}>{t('settings.heading')}</Button>
          </div>
        </>}
        {failed && <p className={css.error} role="alert">{t('create.wizard.failed')}</p>}
      </section>
      <footer className={css.footer}>
        <div>
          {step === 'confirm' && <Button variant="ghost" size="sm" disabled={busy} icon={<IconChevronLeftOutlineRegular size={14} />}
            onClick={() => { setFailed(false); setStep('name') }}>{t('create.wizard.back')}</Button>}
          {step === 'name' && onCancel !== undefined && <Button variant="ghost" size="sm" onClick={onCancel}>{t('confirm.cancel')}</Button>}
        </div>
        <Button type="submit" variant="primary" size="sm" disabled={busy}>
          {t(step === 'name' ? 'create.wizard.next' : step === 'confirm' ? 'create.action' : 'create.wizard.finish')}
          {step === 'confirm' ? null : <IconChevronRightOutlineRegular size={14} />}
        </Button>
      </footer>
    </form>
  )
}

/**
 * Open the workspace wizard from navigation and prevent closing during a write.
 * @param props - wizard props and the close callback.
 * @returns a token-styled workspace creation dialog.
 */
export function SpaceCreationDialog({ onCancel, ...props }: Pick<WizardProps, 't' | 'createSpace' | 'onFinish'> & { readonly onCancel: () => void }): ReactNode {
  const busy = useRef(false)
  return <Modal open title={props.t('create.title')} closeLabel={props.t('confirm.cancel')}
    onClose={() => { if (!busy.current) onCancel() }}>
    <SpaceCreationWizard {...props} onCancel={onCancel} onBusyChange={(value) => { busy.current = value }} />
  </Modal>
}
