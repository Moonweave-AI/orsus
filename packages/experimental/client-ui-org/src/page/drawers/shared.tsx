/** Services, drafts, and form state shared by the organization drawers. */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { UiSpaceMembers, SpaceMemberDirectory } from '@moonweaveai/dsh-client-ui-space/client'
import type { HostObservable, InjectFace } from '@moonweaveai/dsh-client-ui-slots'
import type { ResidentAgents } from '@moonweaveai/dsh-experimental-client-ui-resident/client'
import type { OrgAssignmentCandidate } from '../../chart/types.ts'
import type { OrgEntity } from '../entity.ts'
import type { OrgKey, OrgTranslate } from '../locales.ts'
import type { OrgPerson } from '../model.ts'
import type { OrgData, OrgDataStore } from '../org-data.ts'
import css from '../Org.module.css'

/** Unsaved drawer input kept while a drawer is closed. */
export interface OrgDrafts {
  read(id: string): Readonly<Record<string, string>> | undefined
  write(id: string, draft: Readonly<Record<string, string>> | undefined): void
  /** Drop every draft, such as when another member signs in. */
  reset(): void
}

/**
 * Create an in-memory draft store.
 * @returns the store.
 */
export function createOrgDrafts(): OrgDrafts {
  const drafts = new Map<string, Readonly<Record<string, string>>>()
  return {
    read: id => drafts.get(id),
    write: (id, draft) => {
      if (draft === undefined) drafts.delete(id)
      else drafts.set(id, draft)
    },
    reset: () => { drafts.clear() },
  }
}

/**
 * Bind one drawer's draft to component state.
 * @param drafts - draft store.
 * @param id - drawer identity.
 * @returns the draft, absent while unedited, and its setter.
 */
export function useDraft(drafts: OrgDrafts, id: string): readonly [
  Readonly<Record<string, string>> | undefined, (draft: Readonly<Record<string, string>> | undefined) => void,
] {
  const [draft, setDraft] = useState(() => drafts.read(id))
  return [draft, (next) => {
    drafts.write(id, next)
    setDraft(next)
  }]
}

/** State of the drawer's one pending command. */
export interface OrgCommand {
  readonly busy: boolean
  /** Dictionary key or Host message of the last failure. */
  readonly failure: { readonly key: OrgKey } | { readonly message: string } | undefined
  /**
   * Run a command unless one is pending.
   * @param task - resolves with the failure to show, or nothing on success.
   */
  run(task: () => Promise<OrgCommand['failure']>): void
  /** Whether the drawer is still on screen, checked before navigating after a command. */
  alive(): boolean
}

/**
 * Serialize the commands of one drawer and keep their failure next to the form.
 * @returns the command state.
 */
export function useCommand(): OrgCommand {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<OrgCommand['failure']>()
  const pending = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  return {
    busy,
    failure,
    alive: () => mounted.current,
    run: (task) => {
      if (pending.current) return
      pending.current = true
      setBusy(true)
      setFailure(undefined)
      void task().then(
        (next) => { if (mounted.current) setFailure(next) },
        (error: unknown) => {
          console.error('[client-ui-org] organization command failed', error)
          if (mounted.current) setFailure({ key: 'error.unknownOutcome' })
        },
      ).finally(() => {
        pending.current = false
        if (mounted.current) setBusy(false)
      })
    },
  }
}

/**
 * Show a command's failure next to its form.
 * @param props - command and translation.
 * @returns the alert, or nothing.
 */
export function CommandFailure({ command, t }: { readonly command: OrgCommand; readonly t: OrgTranslate }): ReactNode {
  const { failure } = command
  if (failure === undefined) return null
  return <p className={css.error} role="alert">{'key' in failure ? t(failure.key) : failure.message}</p>
}

/** Commands and sources every drawer receives. */
export type OrgDrawerInjected = InjectFace<{
  watch: () => () => void
  reload: OrgDataStore['reload']
  write: OrgDataStore['write']
  candidates: OrgDataStore['candidates']
  members: UiSpaceMembers
  drafts: OrgDrafts
  show: (entity: OrgEntity) => void
  /** Swap the finished drawer for another one. */
  replace: (entity: OrgEntity) => void
  /** Leave a drawer whose subject is gone. */
  dismiss: () => void
  openPerson: (person: Pick<OrgPerson, 'kind' | 'id'>) => void
  createAgent: (roleId?: string) => void
  hooks: {
    orgData: HostObservable<OrgData>
    orgDirectory: HostObservable<SpaceMemberDirectory>
    orgAgents: HostObservable<ResidentAgents | null>
  }
}>

/** Props of one drawer body. */
export type OrgDrawerProps = OrgDrawerInjected & { readonly t: OrgTranslate }

/** Candidates as last read; absent while loading. */
export type CandidateList =
  | { readonly status: 'done'; readonly value: readonly OrgAssignmentCandidate[] }
  | { readonly status: 'failed' }

/**
 * Read the assignable people and agents, and reread them when the organization changes.
 * @param candidates - guarded Remote read.
 * @param version - value that changes after every reread of the organization.
 * @param enabled - whether to read at all; a viewer who cannot assign never calls the owner-only Remote.
 * @returns the latest list, or `undefined` before the first answer or while disabled.
 */
export function useCandidates(
  candidates: OrgDataStore['candidates'], version: unknown, enabled = true,
): CandidateList | undefined {
  const [list, setList] = useState<CandidateList>()
  useEffect(() => {
    if (!enabled) return undefined
    let live = true
    void candidates().then((outcome) => {
      if (!live || outcome.status === 'stale') return
      setList(outcome.status === 'done' ? { status: 'done', value: outcome.value } : { status: 'failed' })
    })
    return () => { live = false }
  }, [candidates, version, enabled])
  return list
}

/**
 * Choose an assignable person or agent.
 * @param props - candidates, selected `kind:id`, label, and the empty option's text.
 * @returns the labelled select.
 */
export function CandidateSelect({ list, value, onChange, label, empty, disabled, t }: {
  readonly list: CandidateList | undefined
  readonly value: string
  readonly onChange: (value: string) => void
  readonly label: string
  readonly empty: string
  readonly disabled: boolean
  readonly t: OrgTranslate
}): ReactNode {
  return <>
    <label className={css.field}>
      <span>{label}</span>
      <select value={value} disabled={disabled || list?.status !== 'done'} onChange={(event) => { onChange(event.target.value) }}>
        <option value="">{empty}</option>
        {list?.status === 'done' && list.value.map(candidate => <option key={`${candidate.kind}:${candidate.id}`}
          value={`${candidate.kind}:${candidate.id}`}>
          {candidate.name} · {t(candidate.kind === 'agent' ? 'roster.agent' : 'roster.member')}
        </option>)}
      </select>
    </label>
    {list?.status === 'failed' && <p className={css.error} role="alert">{t('role.candidatesFailed')}</p>}
  </>
}

/**
 * Find the selected candidate.
 * @param list - candidates.
 * @param value - selected `kind:id`.
 * @returns the candidate, if it is still offered.
 */
export function selectedCandidate(list: CandidateList | undefined, value: string): OrgAssignmentCandidate | undefined {
  return list?.status === 'done' ? list.value.find(candidate => `${candidate.kind}:${candidate.id}` === value) : undefined
}
