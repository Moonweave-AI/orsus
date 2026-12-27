/**
 * Unified Home composer: hand over a task (Capture with duplicate warning, shortcut, project, assignee, and due date)
 * or ask an agent in a Work Session, plus starter suggestion chips when the workspace has no data yet.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/Capture
 */

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Button, IconPlusOutlineRegular, isComposingKey, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { NO_CAPTURE_SHORTCUT, type CaptureShortcut } from './capture-shortcut.ts'
import { CAPTURE_TITLE_MAX, type CaptureInput, type HomeFields } from './entity.ts'
import { IconArrowUpSend } from './icons.tsx'
import { DUE_CHOICES, dueInstant, type DueChoice, type HomeTranslate } from './model.ts'
import css from './Home.module.css'

/** Request emitted when clicking `Give work` on a free agent so the composer selects that agent and focuses. */
export interface GiveWorkRequest {
  readonly agentId: string
  readonly nonce: number
}

/** Input passed to `onAsk` when starting an interactive Session from Home. */
export interface HomeAskInput {
  readonly prompt: string
  readonly agentId?: string | undefined
  readonly projectId?: string | undefined
}

/** Props of {@link Capture}. */
export interface CaptureProps {
  readonly t: HomeTranslate
  /** Keys to name in the button tooltip, and the focus requests of the command. */
  readonly shortcut?: CaptureShortcut | undefined
  /** Member id, so the picker can say "Me". */
  readonly viewer: string
  /** Why this member cannot file a task; the field and its button are then off. */
  readonly locked?: string | undefined
  readonly choices: HomeFields['choices']
  /** Open tasks for the duplicate warning. */
  readonly openTitles: HomeFields['openTitles']
  readonly now: number
  /** Whether the workspace has no tasks/sessions yet; reveals starter prompt chips. */
  readonly fresh?: boolean | undefined
  /** External request from `Give work` to preselect an agent and focus the field. */
  readonly giveWork?: GiveWorkRequest | undefined
  /** File the task; resolves true once it was filed. */
  readonly onCapture: (input: CaptureInput) => Promise<boolean>
  /** Open a Work Session with the typed question/prompt and chosen agent. */
  readonly onAsk?: ((input: HomeAskInput) => Promise<boolean> | void) | undefined
  /** Create a project inline from the project picker; resolves to the created project id. */
  readonly onCreateProject?: ((name: string) => Promise<string | undefined>) | undefined
}

const ME = '-'
const INBOX = ''
const NEW_PROJECT = '__new:'
const STARTER_KEYS = [
  'capture.starter.folder',
  'capture.starter.week',
  'capture.starter.doc',
  'capture.starter.compare',
] as const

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
 * Render the unified composer and quick-capture bar.
 * @param props - copy, member, pickers' choices, and the filing and sending callbacks.
 * @returns the composer form.
 */
export function Capture({
  t, shortcut = NO_CAPTURE_SHORTCUT, viewer, locked, choices, openTitles, now, fresh, giveWork,
  onCapture, onAsk, onCreateProject,
}: CaptureProps): ReactNode {
  const [text, setText] = useState('')
  const [project, setProject] = useState(INBOX)
  const [who, setWho] = useState(ME)
  const [due, setDue] = useState<DueChoice>('today')
  const [taskMode, setTaskMode] = useState(false)
  const work = onAsk !== undefined && !taskMode
  const [problem, setProblem] = useState<'empty' | 'long' | 'ask' | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [sending, setSending] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const seenRequest = useRef(shortcut.request)
  const seenGiveWork = useRef(giveWork?.nonce ?? 0)

  useEffect(() => {
    if (shortcut.request === seenRequest.current) return
    setTaskMode(true)
    seenRequest.current = shortcut.request
    input.current?.focus()
  }, [shortcut.request])

  useEffect(() => {
    if (giveWork === undefined || giveWork.nonce === seenGiveWork.current) return
    seenGiveWork.current = giveWork.nonce
    setWho(`agent:${giveWork.agentId}`)
    setTaskMode(false)
    input.current?.focus()
  }, [giveWork])

  const duplicate = useMemo(() => {
    const wanted = text.trim().toLowerCase()
    return work || wanted === '' ? undefined : openTitles.find(task => task.title.trim().toLowerCase() === wanted)
  }, [text, openTitles, work])

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (locked !== undefined || sending) return
    if (work) { handleAsk(); return }
    const title = text.trim()
    if (title === '') { setProblem('empty'); return }
    if (title.length > CAPTURE_TITLE_MAX) { setProblem('long'); return }
    if (duplicate !== undefined && !acknowledged) { setAcknowledged(true); return }
    const assignee = parseCaptureAssignee(who)
    const dueAt = dueInstant(due, now)
    setSending(true)
    void onCapture({
      title,
      ...project === INBOX ? {} : { projectId: project },
      ...assignee === undefined ? {} : { assignee },
      ...dueAt === undefined ? {} : { due: dueAt },
    }).then((filed) => {
      if (!filed) return
      setText(current => current === text ? '' : current)
      setProblem(null)
      setAcknowledged(false)
    }).finally(() => { setSending(false) })
  }

  const handleAsk = (): void => {
    if (onAsk === undefined) return
    const prompt = text.trim()
    if (prompt === '') { setProblem('empty'); input.current?.focus(); return }
    const assignee = parseCaptureAssignee(who)
    const agentId = assignee?.kind === 'agent' ? assignee.id : undefined
    setSending(true)
    void Promise.resolve().then<boolean | void>(() => onAsk({
      prompt,
      ...(agentId === undefined ? {} : { agentId }),
      ...(project === INBOX ? {} : { projectId: project }),
    })).then((opened) => {
      if (opened === false) { setProblem('ask'); return }
      setText(current => current === text ? '' : current)
      setProblem(null)
      setAcknowledged(false)
    }, () => { setProblem('ask') }).finally(() => { setSending(false) })
  }

  const projects: kit.Opt<string>[] = [
    { id: INBOX, label: t('capture.projectNone') },
    ...choices.projects.map(row => ({ id: row.id, label: row.title })),
  ]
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
  const assignees: kit.Opt<string>[] = [
    { id: ME, label: work ? t('capture.defaultAgent') : t('capture.unassigned'), sub: work ? t('capture.askHint') : t('capture.unassignedHint') },
    ...work ? [] : choices.people.map(row => ({ id: `person:${row.id}`, label: row.id === viewer ? t('capture.me') : row.name })),
    ...choices.agents.map(row => ({ id: `agent:${row.id}`, label: row.name, ...row.role === undefined ? {} : { sub: row.role } })),
  ]
  const dueLabel: Record<DueChoice, string> = {
    none: t('due.none'), today: t('due.today'), tomorrow: t('due.tomorrow'), monday: t('due.monday'),
  }
  const near = !work && text.length > CAPTURE_TITLE_MAX - 40
  const hint = locked ?? (shortcut.keys.length > 0 ? t('capture.shortcutHint', { keys: shortcut.keys.join(' ') }) : undefined)
  const placeholder = locked ?? t(!work ? 'capture.taskPlaceholder' : fresh === true ? 'capture.placeholderFresh' : 'capture.placeholder')
  const hasDraft = text.trim() !== ''

  return (
    <form className={css.capw} onSubmit={submit}>
      <div className={css.composer} data-err={problem !== null}>
        <textarea
          rows={1}
          ref={input}
          aria-keyshortcuts={shortcut.aria}
          value={text}
          maxLength={work ? undefined : CAPTURE_TITLE_MAX + 40}
          onKeyDown={(event) => {
            // Enter sends; Shift+Enter breaks a line, which a task title does not take.
            if (event.key !== 'Enter' || isComposingKey(event) || (event.shiftKey && work)) return
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }}
          placeholder={placeholder}
          aria-label={t('capture.label')}
          disabled={locked !== undefined}
          aria-invalid={problem !== null}
          onChange={(event) => { setText(event.target.value); setProblem(null); setAcknowledged(false) }}
        />
        {near && (
          <span className={`${css.caption} ${css.tnum}`} data-over={text.length > CAPTURE_TITLE_MAX || undefined}>
            {text.length}/{CAPTURE_TITLE_MAX}
          </span>
        )}
        <div className={css.composerControls}>
          {onAsk !== undefined && (
            <kit.SelectMenu ariaLabel={t('capture.mode')} size="sm" matchWidth={false} width={200}
              value={work ? 'work' : 'task'}
              onChange={(next) => {
                setTaskMode(next === 'task')
                if (next === 'work' && who.startsWith('person:')) setWho(ME)
                setProblem(null)
                setAcknowledged(false)
              }}
              options={[{ id: 'work', label: t('capture.work') }, { id: 'task', label: t('capture.submit') }]} />
          )}
          <kit.Picker<string> ariaLabel={t('capture.project')} size="sm" matchWidth={false} width={220} searchable
            searchPlaceholder={t('capture.projectSearch')} emptyLabel={t('capture.noMatches')}
            value={[project]} onChange={onProjectChange} options={projects}
            {...onCreateProject === undefined ? {} : { loadOptions: loadProjects }}
            summary={selected => (selected[0] as { label: string } | undefined)?.label ?? t('capture.projectNone')} />
          <kit.SelectMenu ariaLabel={t('capture.assignee')} size="sm" matchWidth={false} width={200} numberKeys value={who}
            onChange={setWho} options={assignees} />
          {!work && (
            <kit.SelectMenu ariaLabel={t('capture.due')} size="sm" matchWidth={false} width={180} numberKeys value={due}
              onChange={(next) => { setDue(next) }} options={DUE_CHOICES.map(choice => ({ id: choice, label: dueLabel[choice] }))} />
          )}
          <button
            type="submit"
            className={css.sendBtn}
            data-active={hasDraft || undefined}
            disabled={locked !== undefined || sending}
            aria-busy={sending || undefined}
            title={locked ?? (work ? t('capture.askHint') : hint)}
            aria-label={work ? t('capture.ask') : duplicate !== undefined && !acknowledged ? t('capture.check') : t('capture.submit')}
          >
            <IconArrowUpSend size={16} />
          </button>
        </div>
      </div>
      {problem !== null && (
        <p className={`${css.caption} ${css.err}`} role="alert">
          {problem === 'empty' ? t('capture.empty') : problem === 'ask' ? t('capture.askFailed') : t('capture.long', { max: CAPTURE_TITLE_MAX })}
        </p>
      )}
      {duplicate !== undefined && (
        <p className={`${css.caption} ${css.dup}`} role="status">
          {t(acknowledged ? 'capture.duplicateAck' : 'capture.duplicate', {
            title: duplicate.title, key: duplicate.key === undefined ? '' : `${duplicate.key} `,
          })}
        </p>
      )}
      {fresh === true && !taskMode && !hasDraft && (
        <div className={css.starters}>
          {STARTER_KEYS.map(key => (
            <Button key={key} variant="secondary" size="md" type="button" disabled={locked !== undefined}
              onClick={() => { setText(t(key)); setTaskMode(false); input.current?.focus() }}>
              {t(key)}
            </Button>
          ))}
        </div>
      )}
    </form>
  )
}
