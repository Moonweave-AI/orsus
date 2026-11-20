/**
 * B1 Create Space wizard (SpaceCreationWizard): name, icon and accent, then purpose, then confirm, then next steps.
 * Entered from the SpaceSwitcher "Create Space" entry and the first-run path (`?first=1`, or no Space yet).
 */
import { useState } from 'react'
import { Button, Field, IconArrowRight, IconCheck, IconMail, IconSettings, IconUsers, IconBot, ListRow, Notice, Stepper, TextArea, TextInput, cx } from '../../ds/index.ts'
import { IconFolder } from '../../domain/ui-space/icons.tsx'
import { IconPicker, AccentPicker, SpaceTile } from '../../domain/ui-space/SpaceParts.tsx'
import { actions, useStore, type Accent, type Space } from '../../store/index.ts'
import { useT, useLoc } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { StateGate } from '../../app/StateGate.tsx'
import { useScreenState } from '../../app/screenState.tsx'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES } from '../../app/routes.ts'
import { ACCENTS, ICON_PRESETS, ROUTES_SPACE, errorText } from './model.ts'
import './i18n.ts'
import css from './space.module.css'

const PURPOSES = ['team', 'solo', 'client'] as const

export function SpaceNew({ query }: ScreenProps) {
  const t = useT()
  const loc = useLoc()
  const spaceCount = useStore((s) => s.c.spaces.filter((x) => !x.deletedAt && !x.archivedAt).length)
  const first = query.get('first') === '1' || spaceCount === 0
  const state = useScreenState()
  const [step, setStep] = useState(0)
  const [name, setName] = useState('')
  const [icon, setIcon] = useState('')
  const [accent, setAccent] = useState<Accent>('indigo')
  const [purpose, setPurpose] = useState('')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const preview = useStore((st) => (query.get('done') === '1' ? st.c.spaces.find((x) => x.id === st.currentSpaceId) : undefined))
  const [made, setCreated] = useState<Space | null>(null)
  const created = made ?? preview ?? null
  const nameError = touched && !name.trim() ? t('space.new.nameRequired') : undefined
  const shownIcon = icon || ICON_PRESETS[0] || name.trim().slice(0, 1).toUpperCase()

  const next = (): void => {
    if (step === 0) { setTouched(true); if (!name.trim()) return }
    setStep(step + 1)
  }
  const create = async (): Promise<void> => {
    setBusy(true); setErr('')
    try {
      const sp = await actions.space.createSpace({ name: name.trim(), icon: shownIcon, accent, purpose: purpose.trim() })
      await actions.spaceExt.claimOwner(sp.id)
      setCreated(sp)
    } catch (e) { setErr(errorText(e)) } finally { setBusy(false) }
  }
  const steps = [{ id: 'name', label: t('space.new.step1') }, { id: 'purpose', label: t('space.new.step2') }, { id: 'confirm', label: t('space.new.step3') }]

  if (created) {
    const todo = [
      { id: 'invite', icon: <IconMail size={16} />, title: t('space.done.invite'), body: t('space.done.inviteBody'), go: () => { navigate(ROUTES_SPACE.members + '?invite=1') } },
      { id: 'folder', icon: <IconFolder size={16} />, title: t('space.done.folder'), body: t('space.done.folderBody'), go: () => { navigate(ROUTES_SPACE.settings + '?tab=folders') } },
      { id: 'agent', icon: <IconBot size={16} />, title: t('space.done.agent'), body: t('space.done.agentBody'), go: () => { navigate(ROUTES.workforce) } },
      { id: 'settings', icon: <IconSettings size={16} />, title: t('space.done.settings'), body: t('space.done.settingsBody'), go: () => { navigate(ROUTES_SPACE.settings) } },
    ]
    return (
      <div className={css.wizard}>
        <div className={css.doneHead}>
          <span className={css.doneCheck} aria-hidden="true"><IconCheck size={20} /></span>
          <h1 className={css.wizTitle}>{t('space.done.title', { name: loc(created.name) })}</h1>
          <p className={css.wizLead}>{t('space.done.lead')}</p>
        </div>
        <div className={css.nextSteps} role="list" aria-label={t('space.done.nextLabel')}>
          {todo.map((x) => <ListRow key={x.id} leading={<span className={css.stepIcon}>{x.icon}</span>} title={x.title} subtitle={x.body} onClick={x.go} trailing={<IconArrowRight size={14} />} />)}
        </div>
        <div className={css.wizFooter}><span /><Button variant="accent" onClick={() => { navigate(ROUTES_SPACE.home) }}>{t('space.done.open')}</Button></div>
      </div>
    )
  }

  return (
    <div className={css.wizard}>
      <div className={css.wizHead}>
        <h1 className={css.wizTitle}>{first ? t('space.new.titleFirst') : t('space.new.title')}</h1>
        <p className={css.wizLead}>{first ? t('space.new.leadFirst') : t('space.new.lead')}</p>
      </div>
      <Stepper steps={steps} current={step} />
      <StateGate empty={null} onRetry={() => { setErr('') }}>
        <div className={cx(css.wizCard, css.stepBody)} data-accent-preview={accent}>
          {step === 0 && (
            <>
              <Field label={t('space.new.name')} help={t('space.new.nameHelp')} error={nameError} required>
                <TextInput value={name} autoFocus maxLength={40} placeholder={t('space.new.namePlaceholder')} onChange={(e) => { setName(e.target.value) }} onBlur={() => { setTouched(true) }} onKeyDown={(e) => { if (e.key === 'Enter') next() }} />
              </Field>
              <Field label={t('space.new.icon')}><IconPicker value={shownIcon} onChange={setIcon} /></Field>
              <Field label={t('space.new.accent')} help={t('space.new.accentHelp')}><AccentPicker value={accent} onChange={setAccent} /></Field>
              <div className={css.preview} aria-label={t('space.new.preview')}>
                <SpaceTile icon={shownIcon} accent={accent} size={32} />
                <span className={css.previewText}><strong>{name.trim() || t('space.new.namePlaceholder')}</strong><span>{t('space.new.previewMeta')}</span></span>
              </div>
            </>
          )}
          {step === 1 && (
            <>
              <Field label={t('space.new.purpose')} help={t('space.new.purposeHelp')}>
                <TextArea rows={4} autoFocus value={purpose} maxLength={200} placeholder={t('space.new.purposePlaceholder')} onChange={(e) => { setPurpose(e.target.value) }} />
              </Field>
              <div className={css.suggest} role="group" aria-label={t('space.new.suggest')}>
                <span className={css.muted}>{t('space.new.suggest')}</span>
                {PURPOSES.map((p) => <button key={p} type="button" className={css.chip} onClick={() => { setPurpose(t(`space.new.purpose_${p}`)) }}>{t(`space.new.purposeName_${p}`)}</button>)}
              </div>
            </>
          )}
          {step === 2 && (
            <>
              <dl className={css.summary}>
                <div><dt>{t('space.new.name')}</dt><dd><SpaceTile icon={shownIcon} accent={accent} size={24} /> {name.trim()}</dd></div>
                <div><dt>{t('space.new.accent')}</dt><dd>{t(`settings.accent.${accent}`)}</dd></div>
                <div><dt>{t('space.new.purpose')}</dt><dd>{purpose.trim() || <span className={css.muted}>{t('space.new.purposeNone')}</span>}</dd></div>
                <div><dt>{t('space.new.you')}</dt><dd><IconUsers size={14} /> {t('space.new.youOwner')}</dd></div>
              </dl>
              <Notice tone="info">{t('space.new.confirmNote')}</Notice>
              {err && <Notice tone="danger" title={t('space.err.title')} action={<Button size="sm" onClick={() => { void create() }}>{t('common.retry')}</Button>}>{err}</Notice>}
            </>
          )}
        </div>
      </StateGate>
      <div className={css.wizFooter}>
        {step > 0 ? <Button variant="ghost" onClick={() => { setStep(step - 1) }} disabled={busy}>{t('common.back')}</Button> : first ? <span /> : <Button variant="ghost" onClick={() => { navigate(ROUTES_SPACE.home) }}>{t('common.cancel')}</Button>}
        {step < 2
          ? <Button variant="primary" onClick={next} disabled={state !== 'normal' && state !== 'offline'}>{t('common.next')}</Button>
          : <Button variant="accent" loading={busy} disabled={state === 'forbidden' || state === 'loading'} onClick={() => { void create() }}>{t('space.new.create')}</Button>}
      </div>
    </div>
  )
}
