/** Quick capture: one line that files a task, with the project, assignee, and due pickers that appear on focus. */
import { useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { IconPlusOutlineRegular, kit, Button } from '@moonweaveai/orsus-client-ui-primitives'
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
  /** Create a project inline from the project picker; resolves to the created project id. */
  readonly onCreateProject?: ((name: string) => Promise<string | undefined>) | undefined
}

const ME = '-'
const INBOX = ''
const NEW_PROJECT = '__new:'

/**
 * Parse a `kind:id` assignee option id without truncating colons inside the entity id.
 * @param value - encoded assignee value from the capture picker.
 * @returns parsed assignee reference, or undefined for unassigned or malformed values.
 */
export function parseCaptureAssignee(value: string): { readonly kind: 'person' | 'agent'; readonly id: string } | undefined {
  if (value === ME) return undefined
  const sep = value.indexOf(':')
  if (sep <= 0) return undefined
  const kind = value.slice(0, sep)
  const id = value.slice(sep + 1)
  if ((kind !== 'person' && kind !== 'agent') || id === '') return undefined
  return { kind, id }
}

/**
 * Resolve a project picker selection update, handling cleared or empty selections safely.
 * @param next - selected option ids emitted by the project picker.
 * @returns either a selected project id (or inbox `''`) or an inline project creation request.
 */
export function resolveCaptureProject(
  next: readonly string[],
): { readonly kind: 'select'; readonly id: string } | { readonly kind: 'create'; readonly name: string } {
  const picked = next[0]
  if (picked === undefined || picked === '') return { kind: 'select', id: INBOX }
  if (picked.startsWith(NEW_PROJECT)) {
    const name = picked.slice(NEW_PROJECT.length).trim()
    return name === '' ? { kind: 'select', id: INBOX } : { kind: 'create', name }
  }
  return { kind: 'select', id: picked }
}

/**
 * Render the capture row.
 * @param props - copy, member, pickers' choices, and the filing callback.
 * @returns the capture form.
 */
export function Capture({ t, viewer, choices, openTitles, now, onCapture, onCreateProject }: CaptureProps): ReactNode {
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
    const assignee = parseCaptureAssignee(who)
    const dueAt = dueInstant(due, now)
    void onCapture({
      title,
      ...project === INBOX ? {} : { projectId: project },
      ...assignee === undefined ? {} : { assignee },
      ...dueAt === undefined ? {} : { due: dueAt },
    }).then((filed) => {
      if (!filed) return
      setText('')
      setProblem(null)
      setAcknowledged(false)
    })
  }
  const projects: kit.Opt<string>[] = [{ id: INBOX, label: t('capture.projectNone') }, ...choices.projects.map(row => ({ id: row.id, label: row.title }))]
  const loadProjects = (query: string): Promise<kit.Opt<string>[]> => {
    const trimmed = query.trim()
    const needle = trimmed.toLowerCase()
    const hit = projects.filter(option => needle === '' || option.label.toLowerCase().includes(needle))
    if (onCreateProject === undefined || trimmed === '' || projects.some(option => option.label.toLowerCase() === needle)) {
      return Promise.resolve(hit)
    }
    return Promise.resolve([...hit, { id: `${NEW_PROJECT}${trimmed}`, label: t('capture.createProject', { name: trimmed }), icon: IconPlusOutlineRegular }])
  }
  const onProjectChange = (next: string[]): void => {
    const resolved = resolveCaptureProject(next)
    if (resolved.kind === 'select') { setProject(resolved.id); return }
    if (onCreateProject === undefined) return
    void onCreateProject(resolved.name).then((created) => {
      if (created !== undefined) setProject(created)
    })
  }
  const people: readonly kit.PersonPickerItem[] = [
    ...choices.people.map(row => ({
      id: `person:${row.id}`,
      name: row.id === viewer ? t('capture.me') : row.name,
      kind: 'human' as const,
    })),
    ...choices.agents.map(row => ({
      id: `agent:${row.id}`,
      name: row.name,
      kind: 'agent' as const,
      ...row.role === undefined ? {} : { subtitle: row.role },
    })),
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
        <kit.I icon={IconPlusOutlineRegular} />
        <input value={text} maxLength={CAPTURE_TITLE_MAX + 40} placeholder={t('capture.placeholder')} aria-label={t('capture.label')}
          aria-invalid={problem !== null}
          onChange={(event) => { setText(event.target.value); setProblem(null); setAcknowledged(false) }} />
        {near && <span className={`${css.caption} ${css.tnum}`} style={{ color: text.length > CAPTURE_TITLE_MAX ? 'var(--dsw-danger-fg)' : 'var(--dsw-text-3)' }}>{text.length}/{CAPTURE_TITLE_MAX}</span>}
        <Button variant="secondary" size="md" type="submit" kbd="↵">{duplicate !== undefined && !acknowledged ? t('capture.check') : t('capture.submit')}</Button>
      </div>
      {problem !== null && <p className={`${css.caption} ${css.err}`} role="alert">{problem === 'empty' ? t('capture.empty') : t('capture.long', { max: CAPTURE_TITLE_MAX })}</p>}
      {duplicate !== undefined && <p className={`${css.caption} ${css.dup}`} role="status">{t(acknowledged ? 'capture.duplicateAck' : 'capture.duplicate', { title: duplicate.title })}</p>}
      <div className={css.pick} data-hidden={!(focus || text.trim() !== '')}>
        <kit.Picker<string> ariaLabel={t('capture.project')} size="sm" matchWidth={false} width={220} searchable searchPlaceholder={t('capture.projectSearch')}
          emptyLabel={t('capture.noMatches')} value={[project]} onChange={onProjectChange} options={projects}
          {...onCreateProject === undefined ? {} : { loadOptions: loadProjects }}
          summary={selected => (selected[0] as { label: string } | undefined)?.label ?? t('capture.projectNone')} />
        <kit.PersonPicker
          ariaLabel={t('capture.assignee')}
          size="sm"
          people={people}
          value={who === ME ? null : who}
          allowUnassigned
          unassignedLabel={t('capture.unassigned')}
          onChange={(picked) => { setWho(picked ?? ME) }}
        />
        <kit.SelectMenu ariaLabel={t('capture.due')} size="sm" matchWidth={false} width={180} numberKeys value={due}
          onChange={(next) => { setDue(next) }} options={DUE_CHOICES.map(choice => ({ id: choice, label: dueLabel[choice] }))} />
      </div>
    </form>
  )
}
