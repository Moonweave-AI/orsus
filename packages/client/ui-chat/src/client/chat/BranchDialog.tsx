import { useCallback, useRef, useState, type ReactNode } from 'react'
import { ErrorBar, Button, Dialog, IconBranchOutlineRegular, QuietField, Select, SettingRow } from '@moonweaveai/orsus-client-ui-primitives'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { BranchStep, BranchWorkspaceOwnerProps } from '../contract/slots.ts'
import css from './BranchDialog.module.css'

const NAME_LIMIT = 80

/** One place the branch can start from. */
export interface BranchPoint {
  /** Inclusive log boundary the Host cuts at. */
  readonly seq: number
  readonly turn: number
  /** First line of the message that opened the turn, empty when it has no text. */
  readonly text: string
}

/** A refusal without its error code and record ids, which mean nothing to the person reading it. */
function readableReason(error: unknown): string {
  return (error instanceof Error ? error.message : String(error))
    .replace(/^session fork failed: [\w/-]+: /, '')
    .replace(/ ?"?\b(?:session-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b"?/gi, '')
}

/** Refusals of the Host with words of their own, by error code. */
const REFUSALS = {
  'session/fork-unavailable': 'branch.reason.unavailable',
  'session/agent-busy': 'branch.reason.busy',
  'session/not-found': 'branch.reason.missing',
  'session/migration-required': 'branch.reason.migration',
} as const

function refusalKey(error: unknown): (typeof REFUSALS)[keyof typeof REFUSALS] | undefined {
  const code = /^session fork failed: ([\w/-]+): /.exec(error instanceof Error ? error.message : '')?.[1]
  return Object.entries(REFUSALS).find(([known]) => known === code)?.[1]
}

type BranchDialogProps = PropsLocale<'chat'> & {
  /** Loaded turns, oldest first. */
  readonly points: readonly BranchPoint[]
  /** Boundary of the message whose branch button was pressed. */
  readonly from: number
  readonly defaultName: string
  readonly forkAt: (seq: number) => Promise<SessionId>
  readonly openBranch: (childId: SessionId, name: string) => Promise<void>
  readonly onClose: () => void
  /** Contributed row under the start point. */
  readonly workspaceRow?: (owner: BranchWorkspaceOwnerProps) => ReactNode
}

/**
 * Name a branch and pick its starting turn; the branch is made on confirm. A failure stays
 * here with its reason. Once the branch exists, confirming again runs what has not succeeded on that branch: the
 * contributed row's step, then naming and opening it.
 * @param props - loaded turns, the pressed boundary, the proposed name, the two branch commands, and the optional row.
 * @returns the dialog.
 */
export function BranchDialog({ points, from, defaultName, forkAt, openBranch, onClose, workspaceRow, t }: BranchDialogProps) {
  const [name, setName] = useState(defaultName)
  const [seq, setSeq] = useState(from)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const [child, setChild] = useState<SessionId>()
  const [prepared, setPrepared] = useState(false)
  const pending = useRef(false)
  const step = useRef<BranchStep | undefined>(undefined)
  const setStep = useCallback((next: BranchStep | undefined) => { step.current = next }, [])
  const invalid = name.trim() === '' ? t('branch.nameRequired')
    : name.length > NAME_LIMIT ? t('branch.nameTooLong') : undefined

  const create = async (): Promise<void> => {
    if (pending.current || invalid !== undefined) return
    pending.current = true
    setBusy(true)
    setFailure(undefined)
    const prepare = prepared ? undefined : step.current
    try {
      const childId = child ?? await forkAt(seq)
      setChild(childId)
      if (prepare !== undefined) {
        await prepare(childId, name.trim())
        setPrepared(true)
      }
      await openBranch(childId, name.trim())
      onClose()
    } catch (error) {
      const known = refusalKey(error)
      setFailure(t('branch.failed', { reason: known === undefined ? readableReason(error) : t(known) }))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const close = (): void => { if (!pending.current) onClose() }
  const latest = points.at(-1)?.turn

  return (
    <Dialog
      title={t('branch.title')}
      description={t('branch.description')}
      size="md"
      closeLabel={t('branch.close')}
      onClose={close}
      onSubmit={() => { void create() }}
      dirty={name !== defaultName && !busy}
      discard={{
        title: t('branch.discard.title'), body: t('branch.discard.body'),
        confirm: t('branch.discard.confirm'), cancel: t('branch.discard.cancel'),
      }}
      footer={(
        <>
          <Button variant="ghost" disabled={busy} onClick={close}>{t('branch.cancel')}</Button>
          <Button variant="primary" icon={<IconBranchOutlineRegular size={14} />} kbd="⌘↵"
            loading={busy} disabled={invalid !== undefined} onClick={() => { void create() }}>
            {t('branch.create')}
          </Button>
        </>
      )}
    >
      {/* The rows meet: the dialog body spaces its direct children, not a list of settings. */}
      <div>
        <SettingRow
          label={t('branch.name')}
          {...invalid === undefined ? {} : { error: invalid }}
          control={<QuietField width={260} value={name} onChange={setName} label={t('branch.name')}
            invalid={invalid !== undefined} disabled={busy} />}
        />
        <SettingRow
          label={t('branch.point')}
          control={(
            <Select
              className={css.point}
              ariaLabel={t('branch.point')}
              placeholder={t('branch.point')}
              value={String(seq)}
              disabled={busy || child !== undefined}
              onChange={(id) => { setSeq(Number(id)) }}
              options={points.map(point => ({
                id: String(point.seq),
                label: `${t('branch.turn', { n: point.turn })}${point.text === '' ? '' : ` · ${point.text}`}`
                  + (point.turn === latest ? t('branch.current') : ''),
              }))}
            />
          )}
        />
        {workspaceRow?.({ disabled: busy || prepared, setStep })}
      </div>
      {failure !== undefined && <ErrorBar onDismiss={() => { setFailure(undefined) }}>{failure}</ErrorBar>}
    </Dialog>
  )
}
