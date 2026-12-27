import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ErrorBar,
  Button, Input, IconCheckOutlineRegular, IconChevronRightOutlineRegular,
  IconFolderOpenOutlineRegular, IconInfoOutlineRegular, IconSettingsOutlineRegular, IconUsersOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { SpaceActions } from './store.ts'
import { SpaceIdentityTile } from './SpaceSettings.tsx'
import { SpaceIdentityInputs, type SpaceAccent } from './SpaceIdentityInputs.tsx'
import css from './SpaceCreationWizard.module.css'

/** Existing workspace destinations available after space creation. */
export type SpaceCreationDestination = 'home' | 'settings-folders' | 'settings'

interface WizardProps {
  readonly t: SpaceTranslate
  readonly createSpace: (title: string) => Promise<{ readonly id: string } | null>
  readonly saveIdentity: SpaceActions['saveSpaceIdentity']
  readonly onFinish: (destination: SpaceCreationDestination) => void
  readonly onCancel?: () => void
  readonly onBusyChange?: (busy: boolean) => void
  /** Names of the Spaces the person can see; a second Space may not reuse one. */
  readonly takenNames?: readonly string[] | undefined
}

const stages = ['name', 'purpose', 'confirm'] as const
const suggestions = ['team', 'solo', 'client'] as const

/**
 * Create a Space before saving its identity, and retry that save against the same Space if needed.
 * @param props - commands, locale, and navigation after setup.
 * @returns the identity form, purpose, confirmation, or setup actions.
 */
export function SpaceCreationWizard({
  t, createSpace, saveIdentity, onFinish, onCancel, onBusyChange, takenNames = [] }: WizardProps): ReactNode {
  const id = useId()
  const stageHeading = useRef<HTMLHeadingElement>(null)
  const [step, setStep] = useState(0)
  const [name, setName] = useState('')
  const [icon, setIcon] = useState<string | null>('icon:lucide:folder:default')
  const [accent, setAccent] = useState<SpaceAccent>('indigo')
  const [purpose, setPurpose] = useState('')
  const [created, setCreated] = useState<{ readonly id: string }>()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [failed, setFailed] = useState(false)
  const [touched, setTouched] = useState(false)
  const nameLength = Array.from(name.trim()).length
  const folded = (value: string): string => value.normalize('NFKC').trim().toLowerCase()
  const taken = created === undefined && takenNames.some(other => folded(other) === folded(name))
  const valid = nameLength >= 2 && nameLength <= 24 && !taken
  useEffect(() => { if (step !== 0) stageHeading.current?.focus() }, [step])

  async function advance(): Promise<void> {
    if (pending.current) return
    if (step === 3) { onFinish('home'); return }
    if (!valid) { setTouched(true); return }
    if (step < 2) { setStep(step + 1); return }
    pending.current = true
    setBusy(true)
    setFailed(false)
    onBusyChange?.(true)
    try {
      const space = created ?? await createSpace(name.trim())
      if (space === null) { setFailed(true); return }
      setCreated(space)
      if (await saveIdentity(space.id, { icon, accent, purpose: purpose.trim() })) setStep(3)
      else setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      pending.current = false
      setBusy(false)
      onBusyChange?.(false)
    }
  }

  const setup = [
    { destination: 'settings-folders', icon: <IconFolderOpenOutlineRegular size={16} />, title: 'create.wizard.link', detail: 'space.wizardFolderDetail' },
    { destination: 'settings', icon: <IconSettingsOutlineRegular size={16} />, title: 'settings.heading', detail: 'space.wizardSettingsDetail' },
  ] as const
  return <form className={css.wizard} onSubmit={(event) => { event.preventDefault(); void advance() }} aria-labelledby={`${id}-heading`}>
    <header>
      {step === 3 && <span className={css.doneMark} aria-hidden="true"><IconCheckOutlineRegular size={20} /></span>}
      <h1 id={`${id}-heading`} ref={stageHeading} tabIndex={-1}>{step === 3
        ? t('space.wizardCreated', { name: name.trim() }) : t(onCancel === undefined ? 'space.wizardFirst' : 'create.title')}</h1>
      <p className={css.lead}>{t(step === 3 ? 'create.wizard.readyLead'
        : onCancel === undefined ? 'space.wizardFirstLead' : 'create.wizard.lead')}</p>
    </header>
    {step < 3 && <ol className={css.steps} aria-label={t('create.wizard.progressLabel')}>
      {stages.map((stage, index) => <li key={stage} aria-current={step === index ? 'step' : undefined} data-complete={step > index || undefined}>
        <span aria-hidden="true">{step > index ? <IconCheckOutlineRegular size={14} /> : index + 1}</span>{t(`space.wizardStep.${stage}`)}
      </li>)}
    </ol>}
    <section className={css.body}>
      {step === 0 && <>
        <label className={css.field}>
          <span>{t('space.name')}</span>
          <Input data-modal-autofocus aria-label={t('space.name')} placeholder={t('create.wizard.example')} value={name}
            aria-invalid={taken || touched && !valid} maxLength={48}
            onChange={(event) => { setName(event.target.value) }} onBlur={() => { setTouched(true) }} />
          <span className={taken || touched && !valid ? css.error : css.hint}>
            {taken ? t('space.duplicateName', { name: name.trim() }) : t('create.wizard.nameHint')}
          </span>
        </label>
        <SpaceIdentityInputs icon={icon} accent={accent} setIcon={setIcon} setAccent={setAccent} disabled={false} t={t} />
        <div className={css.preview}><SpaceIdentityTile icon={icon} accent={accent} />
          <span><strong>{name.trim() || t('create.wizard.example')}</strong><span className={css.hint}>{t('space.memberCount.one', { count: 1 })}</span></span>
        </div>
      </>}
      {step === 1 && <>
        <label className={css.field}>
          <span>{t('space.purpose')}</span>
          <textarea rows={4} maxLength={200} value={purpose} placeholder={t('space.wizardPurposePlaceholder')}
            onChange={(event) => { setPurpose(event.target.value) }} />
          <span className={css.hint}>{t('space.wizardPurposeHelp')}</span>
        </label>
        <div className={css.suggestions} aria-label={t('space.wizardSuggested')}>
          <span>{t('space.wizardSuggested')}</span>
          {suggestions.map(value => <Button variant="secondary" key={value} size="sm" onClick={() => {
            setPurpose(t(`space.wizardPurpose.${value}`))
          }}>{t(`space.wizardSuggestion.${value}`)}</Button>)}
        </div>
      </>}
      {step === 2 && <>
        <dl className={css.summary}>
          <div><dt>{t('space.name')}</dt><dd><SpaceIdentityTile icon={icon} accent={accent} /><strong>{name.trim()}</strong></dd></div>
          <div><dt>{t('space.accent')}</dt><dd>{t(`space.accent.${accent}`)}</dd></div>
          <div><dt>{t('space.purpose')}</dt><dd>{purpose.trim() || t('space.noPurpose')}</dd></div>
          <div><dt>{t('space.wizardYou')}</dt><dd><IconUsersOutlineRegular size={16} />{t('role.owner')}</dd></div>
        </dl>
        <p className={css.notice}><IconInfoOutlineRegular aria-hidden="true" size={16} /><span>{t('space.wizardConfirmNote')}</span></p>
      </>}
      {step === 3 && <div className={css.setup}>
        {setup.map(item => <button type="button" className={css.setupRow} key={item.destination} aria-label={t(item.title)}
          onClick={() => { onFinish(item.destination) }}>
          {item.icon}<span><strong>{t(item.title)}</strong><span className={css.hint}>{t(item.detail)}</span></span>
          <IconChevronRightOutlineRegular size={14} />
        </button>)}
      </div>}
      {failed && <ErrorBar>{t(created === undefined ? 'create.wizard.failed' : 'space.wizardIdentityFailed')}</ErrorBar>}
    </section>
    <footer className={css.footer}>
      <div>
        {(step === 1 || step === 2) && created === undefined && <Button variant="ghost" disabled={busy}
          onClick={() => { setFailed(false); setStep(step - 1) }}>{t('create.wizard.back')}</Button>}
        {step === 0 && onCancel !== undefined && <Button variant="ghost" onClick={onCancel}>{t('confirm.cancel')}</Button>}
      </div>
      <Button type="submit" variant="primary" disabled={busy}>
        {t(step < 2 ? 'create.wizard.next' : step === 2 ? 'create.title' : 'create.wizard.finish')}
      </Button>
    </footer>
  </form>
}
