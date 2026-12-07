import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Dialog, IconCloseOutlineRegular, QuietField, SettingRow } from '@moonweaveai/cantilune-client-ui-primitives'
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
 * @param props - directory, existing groups and callbacks.
 * @returns the dialog.
 */
export function NewSheet({ t, dir, self, groups, onCreate, onClose }: NewSheetProps) {
  const [to, setTo] = useState<readonly string[]>([])
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [typed, setTyped] = useState<string | null>(null)
  const [outcome, setOutcome] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const suggestions = dir.all.filter(person => person.status === 'active' && person.id !== self && !to.includes(person.id)
    && person.name.toLowerCase().includes(query.toLowerCase()))
  useEffect(() => { input.current?.focus() }, [])
  useEffect(() => { setActive(0) }, [query])
  const group = to.length > 1
  const generated = to.slice(0, 3).map(id => dir.name(id)).join(t('copy')) + (to.length > 3 ? t('copy3') : '')
  const name = typed ?? generated
  const wanted = name.trim().toLowerCase()
  const taken = group && groups.some(existing => existing.kind === 'group' && existing.name.trim().toLowerCase() === wanted)
  const nameError = group && name.trim() === ''
    ? t('aNameIsRequired')
    : taken ? t('aGroupWithThisName2') : ''
  const ready = to.length === 1 || (group && outcome.trim() !== '' && nameError === '')
  const add = (id: string): void => {
    if (!to.includes(id) && to.length < MAX_MEMBERS) setTo([...to, id])
    setQuery('')
    input.current?.focus()
  }
  const create = (): void => { if (ready) onCreate(to, name.trim(), outcome.trim()) }
  const key = (event: KeyboardEvent<HTMLInputElement>): void => {
    // oxlint-disable-next-line typescript/no-deprecated -- keyCode 229 signals IME composition on WebKit/Electron.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    const pick = suggestions[active]
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(Math.min(active + 1, suggestions.length - 1)) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(Math.max(active - 1, 0)) }
    else if (event.key === 'Enter' && !(event.metaKey || event.ctrlKey) && pick !== undefined) { event.preventDefault(); add(pick.id) }
    else if (event.key === 'Backspace' && query === '' && to.length > 0) setTo(to.slice(0, -1))
  }
  const first = to[0]
  return (
    <Dialog title={t('newMessage')} size="md" onClose={onClose} onSubmit={create} closeLabel={t('close')}
      footer={(
        <>
          <Button v="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button v="primary" disabled={!ready} onClick={create}>
            {group ? t('createGroup') : to.length === 1 ? t('openDm') : t('start')}
          </Button>
        </>
      )}>
      <div className={css.col} style={{ gap: 12 }}>
        <div className={css.toField} onClick={() => { input.current?.focus() }}>
          <span className={css.lab}>{t('to')}</span>
          {to.map(id => (
            <span className={css.tok} key={id}>
              <PersonAvatar dir={dir} id={id} size={20} />{dir.name(id)}
              <button type="button" aria-label={t('remove2', { p1: dir.name(id) })}
                onClick={(event) => { event.stopPropagation(); setTo(to.filter(other => other !== id)) }}>
                <IconCloseOutlineRegular size={10} />
              </button>
            </span>
          ))}
          <input ref={input} data-autofocus value={query} aria-label={t('to2')} onChange={(event) => { setQuery(event.target.value) }}
            onKeyDown={key}
            placeholder={to.length > 0 ? '' : t('pickAgentsOrPeopleFor')} />
        </div>
        <div className={css.sug} role="listbox" aria-label={t('suggestions')}>
          {suggestions.map((person, index) => (
            <button key={person.id} type="button" className={css.sugRow} role="option" aria-selected={false} data-active={index === active}
              onMouseEnter={() => { setActive(index) }} onClick={() => { add(person.id) }}>
              <PersonAvatar dir={dir} id={person.id} size={28} />
              <span className={`${css.grow} ${css.col}`}>
                <span className={`${css.ui} ${css.c1}`}>{person.name}</span>
                <span className={`${css.caption} ${css.c3}`}>{person.kind === 'agent' ? t('agent') : t('member')}</span>
              </span>
            </button>
          ))}
          {suggestions.length === 0 && (
            <div className={`${css.uiReg} ${css.c3}`} style={{ padding: 16, textAlign: 'center' }}>
              {query.trim() === '' ? t('noMatchingAgents') : t('noAgentNamed', { p1: query.trim() })}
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
                <span className={css.tnum}>{to.length}/{MAX_MEMBERS}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  )
}
