/** The dialog that writes or imports a skill. */

import { useState, type ReactNode } from 'react'
import { Button, Dialog, IconWarningTriangleOutlineRegular, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { CustomizeModel, Outcome, SkillDraft } from '../controller.ts'
import type { CustomizeT } from '../locales.ts'
import { EXTENSION_DOMAIN_CATEGORIES, normalizeExtensionCategory, type ExtensionDomainCategory, type SkillEntity } from '../types.ts'
import { DOMAIN_KEYS } from './domains.ts'
import css from '../Customize.module.css'

const { Chip, I } = kit

const NAME = /^[a-z0-9][a-z0-9-]{0,47}$/
const BODY_MAX = 65_536

function readFirstInspectedSkill(value: unknown): {
  readonly slug?: string
  readonly description?: string
  readonly body?: string
  readonly category?: ExtensionDomainCategory
} | undefined {
  if (typeof value !== 'object' || value === null || !('skills' in value)) return undefined
  const skills = (value as { readonly skills?: unknown }).skills
  if (!Array.isArray(skills) || skills.length === 0) return undefined
  const first: unknown = skills[0]
  if (typeof first !== 'object' || first === null) return undefined
  const rec = first as Record<string, unknown>
  const category = normalizeExtensionCategory(typeof rec['category'] === 'string' ? rec['category'] : undefined)
  return {
    ...(typeof rec['slug'] === 'string' ? { slug: rec['slug'] } : {}),
    ...(typeof rec['description'] === 'string' ? { description: rec['description'] } : {}),
    ...(typeof rec['body'] === 'string' ? { body: rec['body'] } : {}),
    ...(category === undefined ? {} : { category }),
  }
}

/**
 * Edit one skill, or create it.
 * @param props - workspace model, the skill, and commands.
 * @returns the dialog.
 */
export function SkillEditor({
  t, model, skill, onClose, onSave, onInspectSource,
}: {
  readonly t: CustomizeT
  readonly model: CustomizeModel
  readonly skill: SkillEntity | undefined
  readonly onClose: () => void
  readonly onSave: (draft: SkillDraft) => Promise<Outcome>
  readonly onInspectSource: (source: string) => Promise<Outcome>
}): ReactNode {
  const [name, setName] = useState(skill?.name[1] ?? '')
  const [desc, setDesc] = useState(skill?.desc[1] ?? '')
  const [body, setBody] = useState(skill?.body ?? '')
  const [scope, setScope] = useState<'space' | 'personal'>(skill?.scope === 'personal' ? 'personal' : 'space')
  const [skillCategory, setSkillCategory] = useState<ExtensionDomainCategory | 'auto'>(skill?.category ?? 'auto')
  const [agents, setAgents] = useState<string[]>([...skill?.agents ?? []])
  const [importUrl, setImportUrl] = useState('')
  const [importing, setImporting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const clash = model.skills.some(other => other.id !== skill?.id && other.name[1] === name)
  // The name is the skill's folder on disk, so an existing skill keeps it.
  const nameError = name === '' || skill !== undefined ? undefined : !NAME.test(name) ? t('lowercaseLettersDigitsAndHyphens') : clash ? t('aSkillWithThisName') : undefined
  const over = body.length > BODY_MAX
  const ok = name !== '' && nameError === undefined && desc.trim() !== '' && body.trim() !== '' && !over && !busy
  const fetchFromUrl = (): void => {
    const trimmed = importUrl.trim()
    setImporting(true)
    setSubmitError(null)
    void onInspectSource(trimmed).then((outcome) => {
      setImporting(false)
      if (!outcome.ok) {
        setSubmitError(t(outcome.key))
        return
      }
      const parsed = readFirstInspectedSkill(outcome.value)
      if (parsed === undefined) {
        setSubmitError(t('importSkillUrlNoSkill'))
        return
      }
      if (parsed.slug !== undefined && parsed.slug !== '') setName(parsed.slug)
      if (parsed.description !== undefined && parsed.description !== '') setDesc(parsed.description)
      if (parsed.body !== undefined && parsed.body !== '') setBody(parsed.body)
      if (parsed.category !== undefined) setSkillCategory(parsed.category)
    })
  }
  const save = (): void => {
    if (!ok) return
    setBusy(true)
    setSubmitError(null)
    const draft: SkillDraft = {
      name,
      desc,
      body,
      scope,
      agents,
      ...(skillCategory === 'auto' ? {} : { category: skillCategory }),
    }
    void onSave(draft).then((outcome) => {
      setBusy(false)
      if (outcome.ok) onClose()
      else setSubmitError(t(outcome.key))
    })
  }
  const discard = { title: t('discardUnsavedChanges'), body: t('yourEditsToThisSkill'), confirm: t('discard'), cancel: t('keepEditing') }
  return (
    <Dialog soft title={skill === undefined ? t('newSkill') : t('editSkill')} description={t('aSkillIsWrittenInstructions')} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={save}
      dirty={name !== '' || desc !== '' || body !== ''} discard={discard}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" kbd="⌘↵" disabled={!ok} onClick={save}>{skill === undefined ? t('create') : t('save')}</Button></>}>
      <div className={css.form} data-fields="form">
        {submitError !== null && <div className={css.banner} data-v="danger" role="alert"><I icon={IconWarningTriangleOutlineRegular} size={14} /><span>{submitError}</span></div>}
        {skill === undefined && (
          <kit.Field label={t('importSkillUrlLabel')}>
            <div className={css.inlineRow}>
              <kit.Input
                aria-label={t('importSkillUrlLabel')}
                value={importUrl}
                onChange={(event) => { setImportUrl(event.target.value) }}
                placeholder={t('importSkillUrlPlaceholder')}
              />
              <Button size="sm" variant="secondary" disabled={importUrl.trim() === '' || importing || busy} onClick={fetchFromUrl}>
                {importing ? t('importingSkillUrl') : t('importSkillUrlAction')}
              </Button>
            </div>
          </kit.Field>
        )}
        <kit.Field label={t('name')} {...nameError === undefined ? { hint: t(skill === undefined ? 'agentsUseThisNameTo2' : 'skillNameStays') } : { error: nameError }}><kit.Input value={name} readOnly={skill !== undefined} onChange={(event) => { setName(event.target.value) }} placeholder={t('skillNamePlaceholder')} /></kit.Field>
        <kit.Field label={t('description')} hint={t('oneSentenceWhenShouldThis')}><kit.Input value={desc} onChange={(event) => { setDesc(event.target.value) }} /></kit.Field>
        <div className={css.fieldGroup}>
          <div className={css.fieldLabel}>{t('scope')}</div>
          <div className={css.chips} role="group" aria-label={t('scope')}>
            <Chip on={scope === 'space'} onClick={() => { setScope('space') }}>{t('spaceAllMembersAndAgents')}</Chip>
            <Chip on={scope === 'personal'} onClick={() => { setScope('personal') }}>{t('personalOnlyMe')}</Chip>
          </div>
        </div>
        <div className={css.fieldGroup}>
          <div className={css.fieldLabel}>{t('category')}</div>
          <div className={css.chips} role="group" aria-label={t('category')}>
            <Chip on={skillCategory === 'auto'} onClick={() => { setSkillCategory('auto') }}>{t('categoryAuto')}</Chip>
            {EXTENSION_DOMAIN_CATEGORIES.map(domain => (
              <Chip key={domain} on={skillCategory === domain} onClick={() => { setSkillCategory(domain) }}>
                {t(DOMAIN_KEYS[domain])}
              </Chip>
            ))}
          </div>
        </div>
        <kit.Field label={t('skillFileLabel')} {...over ? { error: t('charactersOver', { n: body.length - BODY_MAX }) } : { hint: `${body.length} / ${BODY_MAX}` }}><textarea className={css.area} rows={8} value={body} onChange={(event) => { setBody(event.target.value) }} aria-label={t('skillFileLabel')} /></kit.Field>
        {model.agents.length > 0 && (
          <div className={css.fieldGroup}>
            <div className={css.fieldLabel}>{t('whichAgentsCanUseIt')}</div>
            <div className={css.chips} role="group" aria-label={t('whichAgentsCanUseIt')}>{model.agents.map(agent => <Chip key={agent.id} on={agents.includes(agent.id)} onClick={() => { setAgents(agents.includes(agent.id) ? agents.filter(id => id !== agent.id) : [...agents, agent.id]) }}>{agent.name}</Chip>)}</div>
          </div>
        )}
      </div>
    </Dialog>
  )
}
