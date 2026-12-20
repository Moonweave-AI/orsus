import { useMemo, useState } from 'react'
import { Dialog, IconCloseOutlineRegular, QuietField, SettingRow, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { Button } from './ui.ts'
import type { MessagesT } from './types.ts'
import type { GroupEntity } from './entities.ts'
import { MAX_MEMBERS, type Directory } from './model.ts'
import { PersonAvatar } from './Faces.tsx'
import css from './Messages.module.css'

/** Props of {@link NewSheet}. */
export interface NewSheetProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  /** Existing conversations, for the duplicate group name check. */
  readonly groups: readonly GroupEntity[]
  /** Called with the chosen people, the group name and the outcome; one person means a direct message. */
  readonly onCreate: (to: readonly string[], name: string, outcome: string) => void
  readonly onClose: () => void
}

/**
 * New-message dialog: pick one person for a direct message or two to six for a group with a name and a goal.
 * Uses the canonical unified {@link lab.PersonPicker} for person/agent selection.
 * @param props - directory, existing groups and callbacks.
 * @returns the dialog.
 */
export function NewSheet({ t, dir, self, groups, onCreate, onClose }: NewSheetProps) {
  const [to, setTo] = useState<readonly string[]>([])
  const [typed, setTyped] = useState<string | null>(null)
  const [outcome, setOutcome] = useState('')
  const pickerPeople = useMemo<readonly kit.PersonPickerItem[]>(
    () => dir.all
      .filter(person => person.status === 'active' && person.id !== self)
      .map(person => ({
        id: person.id,
        name: person.name,
        kind: person.kind,
        subtitle: person.kind === 'agent' ? t('agent') : t('member'),
      })),
    [dir.all, self, t],
  )
  const maxMembers = groups.find(item => item.maxMembers !== undefined)?.maxMembers ?? MAX_MEMBERS
  const maxRecipients = Math.max(2, maxMembers - 1)
  const group = to.length > 1
  const generated = to.slice(0, 3).map(id => dir.name(id)).join(t('copy')) + (to.length > 3 ? t('copy3') : '')
  const name = typed ?? generated
  const wanted = name.trim().toLowerCase()
  const taken = group && groups.some(existing => existing.kind === 'group' && existing.name.trim().toLowerCase() === wanted)
  const nameError = group && name.trim() === ''
    ? t('aNameIsRequired')
    : taken ? t('aGroupWithThisName2') : ''
  const ready = to.length === 1 || (group && outcome.trim() !== '' && nameError === '')
  const create = (): void => { if (ready) onCreate(to, name.trim(), outcome.trim()) }
  const first = to[0]
  return (
    <Dialog title={t('newMessage')} size="md" onClose={onClose} onSubmit={create} closeLabel={t('close')}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" disabled={!ready} onClick={create}>
            {group ? t('createGroup') : to.length === 1 ? t('openDm') : t('start')}
          </Button>
        </>
      )}>
      <div className={css.col} style={{ gap: 12 }}>
        <div className={css.col} style={{ gap: 8 }}>
          <kit.PersonPicker
            multiple
            matchWidth
            people={pickerPeople}
            value={to}
            ariaLabel={t('to2')}
            placeholder={t('pickAgentsOrPeopleFor')}
            searchPlaceholder={t('searchAgentsOrPeople')}
            emptyLabel={t('noMatchingAgents')}
            agentBadgeLabel={t('agent')}
            onChange={(ids) => { setTo(ids.slice(0, maxRecipients)) }}
          />
          {to.length > 0 && (
            <div className={css.toField}>
              <span className={css.lab}>{t('to')}</span>
              {to.map(id => (
                <span className={css.tok} key={id}>
                  <PersonAvatar dir={dir} id={id} size={20} />{dir.name(id)}
                  <button type="button" aria-label={t('remove2', { p1: dir.name(id) })}
                    onClick={() => { setTo(to.filter(other => other !== id)) }}>
                    <IconCloseOutlineRegular size={10} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
        {to.length === 1 && (
          <p className={`${css.caption} ${css.c3}`} style={{ margin: 0 }}>
            {t('youAlreadyHaveADm')}
          </p>
        )}
        {group && (
          <div className={css.sheetSec}>
            <SettingRow label={t('groupName')} {...(nameError === '' ? {} : { error: nameError })}
              control={<QuietField width={260} value={name} onChange={setTyped} label={t('groupName')} invalid={nameError !== ''} />} />
            <SettingRow label={t('sharedGoal')} desc={t('required')}
              control={<QuietField width={260} value={outcome} onChange={setOutcome} label={t('sharedGoal')}
                placeholder={t('oneLineWhatAndWho')} />} />
            {first !== undefined && (
              <div className={`${css.caption} ${css.c3}`}>
                {t('wasAddedFirstAndLeads', { p1: dir.name(first) })}{' '}
                <span className={css.tnum}>{to.length + 1}/{maxMembers}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  )
}
