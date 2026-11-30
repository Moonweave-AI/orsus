/** Quick capture: one line that files a task, with the project, assignee, and due pickers that appear on focus. */
import { useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { IconPlusOutlineRegular, lab } from '@moonweaveai/dsh-client-ui-primitives'
import { CAPTURE_TITLE_MAX, type CaptureInput, type HomeFields } from './entity.ts'
import { DUE_CHOICES, dueInstant, type DueChoice, type HomeTranslate } from './model.ts'
import css from './Home.module.css'

/** Props of {@link Capture}. */
export interface CaptureProps {
  readonly t: HomeTranslate
  /** Member id, so the picker can say "Me". */
  readonly viewer: string
  readonly choices: HomeFields['choices']
  /** Open tasks for the duplicate warning. */
  readonly openTitles: HomeFields['openTitles']
  readonly now: number
  /** File the task; resolves true once it was filed. */
  readonly onCapture: (input: CaptureInput) => Promise<boolean>
}

const ME = '-'
const INBOX = ''

/**
 * Render the capture row.
 * @param props - copy, member, pickers' choices, and the filing callback.
 * @returns the capture form.
 */
export function Capture({ t, viewer, choices, openTitles, now, onCapture }: CaptureProps): ReactNode {
  const [text, setText] = useState('')
  const [project, setProject] = useState(INBOX)
  const [who, setWho] = useState(ME)
  const [due, setDue] = useState<DueChoice>('today')
  const [focus, setFocus] = useState(false)
  const [problem, setProblem] = useState<'empty' | 'long' | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const duplicate = useMemo(() => {
    const wanted = text.trim().toLowerCase()
    return wanted === '' ? undefined : openTitles.find(task => task.title.trim().toLowerCase() === wanted)
  }, [text, openTitles])

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    const title = text.trim()
    if (title === '') { setProblem('empty'); return }
    if (title.length > CAPTURE_TITLE_MAX) { setProblem('long'); return }
    if (duplicate !== undefined && !acknowledged) { setAcknowledged(true); return }
    const [kind, id] = who === ME ? [undefined, undefined] : who.split(':') as ['person' | 'agent', string]
    const dueAt = dueInstant(due, now)
    void onCapture({
      title,
      ...project === INBOX ? {} : { projectId: project },
      ...kind === undefined ? {} : { assignee: { kind, id } },
      ...dueAt === undefined ? {} : { due: dueAt },
    }).then((filed) => {
      if (!filed) return
      setText('')
      setProblem(null)
      setAcknowledged(false)
    })
  }
  const projects: lab.Opt<string>[] = [{ id: INBOX, label: t('capture.projectNone') }, ...choices.projects.map(row => ({ id: row.id, label: row.title }))]
  const people: lab.Opt<string>[] = [
    { id: ME, label: t('capture.unassigned'), sub: t('capture.unassignedHint') },
    ...choices.people.map(row => ({ id: `person:${row.id}`, label: row.id === viewer ? t('capture.me') : row.name })),
    ...choices.agents.map(row => ({ id: `agent:${row.id}`, label: row.name, ...row.role === undefined ? {} : { sub: row.role } })),
  ]
  const dueLabel: Record<DueChoice, string> = {
    none: t('due.none'), today: t('due.today'), tomorrow: t('due.tomorrow'), monday: t('due.monday'),
  }
  const near = text.length > CAPTURE_TITLE_MAX - 40
  return (
    <form className={css.capw} onSubmit={submit} onFocus={() => { setFocus(true) }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget) && document.querySelector('[role=listbox],[role=menu]') === null) setFocus(false)
      }}>
      <div className={css.cap} data-err={problem !== null}>
        <lab.I icon={IconPlusOutlineRegular} />
        <input value={text} maxLength={CAPTURE_TITLE_MAX + 40} placeholder={t('capture.placeholder')} aria-label={t('capture.label')}
          aria-invalid={problem !== null}
          onChange={(event) => { setText(event.target.value); setProblem(null); setAcknowledged(false) }} />
        {near && <span className={`${css.caption} ${css.tnum}`} style={{ color: text.length > CAPTURE_TITLE_MAX ? 'var(--dsw-danger-fg)' : 'var(--dsw-text-3)' }}>{text.length}/{CAPTURE_TITLE_MAX}</span>}
        <lab.Button v="secondary" size="md" type="submit" kbd="↵">{duplicate !== undefined && !acknowledged ? t('capture.check') : t('capture.submit')}</lab.Button>
      </div>
      {problem !== null && <p className={`${css.caption} ${css.err}`} role="alert">{problem === 'empty' ? t('capture.empty') : t('capture.long', { max: CAPTURE_TITLE_MAX })}</p>}
      {duplicate !== undefined && <p className={`${css.caption} ${css.dup}`} role="status">{t(acknowledged ? 'capture.duplicateAck' : 'capture.duplicate', { title: duplicate.title })}</p>}
      <div className={css.pick} data-hidden={!(focus || text.trim() !== '')}>
        <lab.Picker<string> ariaLabel={t('capture.project')} size="sm" matchWidth={false} width={220} searchable searchPlaceholder={t('capture.projectSearch')}
          emptyLabel={t('capture.noMatches')} value={[project]} onChange={(next) => { setProject(next[0] as string) }} options={projects}
          summary={selected => (selected[0] as { label: string }).label} />
        <lab.SelectMenu ariaLabel={t('capture.assignee')} size="sm" matchWidth={false} width={200} numberKeys value={who} onChange={setWho} options={people} />
        <lab.SelectMenu ariaLabel={t('capture.due')} size="sm" matchWidth={false} width={180} numberKeys value={due}
          onChange={(next) => { setDue(next) }} options={DUE_CHOICES.map(choice => ({ id: choice, label: dueLabel[choice] }))} />
      </div>
    </form>
  )
}
