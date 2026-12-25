import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Dialog, IconCloseOutlineMedium, QuietField, SettingRow, kit, isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import { Button, IconButton } from './ui.ts'
import type { MessagesT } from './types.ts'
import type { GroupEntity } from './entities.ts'
import { MAX_MEMBERS, personText, type Directory } from './model.ts'
import { PersonAvatar } from './Faces.tsx'
import css from './Messages.module.css'

/** Props of {@link NewSheet}. */
export interface NewSheetProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  /** Existing conversations, for the duplicate group name and existing direct message checks. */
  readonly groups: readonly GroupEntity[]
  /** Called with the chosen people, the group name and the outcome; one person means a direct message. */
  readonly onCreate: (to: readonly string[], name: string, outcome: string) => void
  readonly onClose: () => void
}

/**
 * New-message dialog: a recipients field with chips and suggestions. One recipient opens a direct message; two or more
 * create a group with a name and a shared goal.
 * @param props - directory, existing groups and callbacks.
 * @returns the dialog.
 */
export function NewSheet({ t, dir, self, groups, onCreate, onClose }: NewSheetProps) {
  const [to, setTo] = useState<readonly string[]>([])
  const [typed, setTyped] = useState<string | null>(null)
  const [outcome, setOutcome] = useState('')
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const maxMembers = groups.find(item => item.maxMembers !== undefined)?.maxMembers ?? MAX_MEMBERS
  // The group record also counts the member who starts it.
  const maxRecipients = Math.max(2, maxMembers - 1)
  const full = to.length >= maxRecipients
  const needle = query.trim().toLowerCase()
  const suggestions = full ? [] : dir.all.filter(person => person.status === 'active' && person.id !== self
    && !to.includes(person.id) && person.name.toLowerCase().includes(needle))
  useEffect(() => { setActive(0) }, [needle, to])
  useEffect(() => {
    if (input.current === document.activeElement) {
      const option = list.current?.querySelector('[data-active="true"]')
      if (option != null && typeof option.scrollIntoView === 'function') option.scrollIntoView({ block: 'nearest' })
    }
  }, [active])
  const add = (id: string): void => {
    setTo([...to, id])
    setQuery('')
    input.current?.focus()
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (isComposingKey(event)) return
    const highlighted = suggestions[active]
    if (event.key === 'ArrowDown' && highlighted !== undefined) { event.preventDefault(); setActive(Math.min(active + 1, suggestions.length - 1)) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(Math.max(active - 1, 0)) }
    else if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && highlighted !== undefined) { event.preventDefault(); add(highlighted.id) }
    else if (event.key === 'Backspace' && query === '' && to.length > 0) setTo(to.slice(0, -1))
  }
  const group = to.length > 1
  const suggested = to.slice(0, 3).map(dir.name).join(t('copy')) + (to.length > 3 ? t('etc') : '')
  const name = typed ?? suggested
  const taken = groups.some(item => item.kind === 'group' && item.name.trim().toLowerCase() === name.trim().toLowerCase())
  const nameError = !group ? '' : name.trim() === '' ? t('aNameIsRequired') : taken ? t('aGroupWithThisName') : ''
  const ready = to.length === 1 || (group && outcome.trim() !== '' && nameError === '')
  const [only] = to
  const exists = to.length === 1 && only !== undefined && groups.some(item => item.kind === 'dm' && item.members.includes(only))
  const lead = to.find(id => !dir.human(id))
  // Reached only through the primary button or its shortcut, both off until the sheet is ready.
  const submit = (): void => {
    onCreate(to, group ? name.trim() : '', group ? outcome.trim() : '')
  }
  return (
    <Dialog title={t('newMessage')} size="md" onClose={onClose} onSubmit={submit} dirty={to.length > 0} closeLabel={t('close')}
      discard={{ title: t('discardTitle'), body: t('discardBody'), confirm: t('discardConfirm'), cancel: t('discardKeep') }}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" kbd="⌘↵" disabled={!ready} onClick={submit}>
            {group ? t('createGroup') : exists ? t('openDm') : t('start')}
          </Button>
        </>
      )}>
      <div className={css.newBody}>
        <div className={css.toField} onClick={() => { input.current?.focus() }}>
          <span className={css.lab}>{t('to')}</span>
          {to.map(id => (
            <span className={css.tok} key={id}>
              <PersonAvatar dir={dir} id={id} size={18} />{dir.name(id)}
              <IconButton size="xs" icon={IconCloseOutlineMedium} label={t('removeRecipient', { p1: dir.name(id) })}
                onClick={() => { setTo(to.filter(other => other !== id)) }} />
            </span>
          ))}
          <input ref={input} data-autofocus="" value={query} readOnly={full} aria-label={t('toLabel')}
            placeholder={to.length > 0 ? '' : t('searchAgentsOrPeople')} onKeyDown={onKeyDown}
            onChange={(event) => { setQuery(event.target.value) }} />
        </div>
        {full
          ? <p className={`${css.caption} ${css.c3}`} role="status">{t('theGroupIsFullRemove')}</p>
          : (
            <div className={css.sug} ref={list} role="listbox" aria-label={t('suggestions')}>
              {suggestions.map((person, index) => {
                const role = [personText(person, 'title'), personText(person, 'model')].filter(part => part !== '').join(' · ')
                const waiting = groups.some(item => item.needs && item.attn === person.id)
                const agent = !dir.human(person.id)
                const paused = agent && person.paused === true
                const state: kit.AvState | undefined = waiting ? 'waiting' : undefined
                const statusLabel = waiting ? t('waitingForYou') : paused ? t('paused') : ''
                return (
                  <button type="button" key={person.id} className={css.sugRow} role="option" aria-selected={false}
                    data-active={index === active} onMouseEnter={() => { setActive(index) }} onClick={() => { add(person.id) }}>
                    <PersonAvatar dir={dir} id={person.id} size={28} state={state} activity={!waiting && paused ? 'paused' : undefined} />
                    <span className={`${css.grow} ${css.col}`}>
                      <span className={`${css.ui} ${css.c1}`}>{person.name}</span>
                      {role !== '' && <span className={`${css.caption} ${css.c3}`}>{role}</span>}
                    </span>
                    {statusLabel !== '' && <span className={`${css.caption} ${css.c3}`}>{statusLabel}</span>}
                  </button>
                )
              })}
              {suggestions.length === 0 && (
                <div className={`${css.uiReg} ${css.c3}`} style={{ padding: 16, textAlign: 'center' }}>
                  {needle === '' ? t('noMatchingAgents') : t('noAgentNamed', { p1: query.trim() })}
                </div>
              )}
            </div>
          )}
        {exists && <p className={`${css.caption} ${css.c3}`}>{t('existingDm')}</p>}
        {group && (
          <div className={css.sheetSec}>
            <SettingRow label={t('groupName')} {...(nameError === '' ? {} : { error: nameError })}
              control={<QuietField width={260} value={name} onChange={setTyped} label={t('groupName')} invalid={nameError !== ''} />} />
            <SettingRow label={t('sharedGoal')} desc={t('required')}
              control={<QuietField width={260} value={outcome} onChange={setOutcome} placeholder={t('goalPlaceholder')} label={t('sharedGoal')} />} />
            <div className={`${css.row} ${css.gap2} ${css.caption} ${css.c3}`}>
              <span className={css.grow}>{lead === undefined ? t('addAnAgentToLead') : t('leadChooses', { p1: dir.name(lead) })}</span>
              <span>{to.length + 1}/{maxMembers}</span>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  )
}
