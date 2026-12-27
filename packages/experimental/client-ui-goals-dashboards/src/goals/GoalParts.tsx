/** Shared Goal atoms, visual mapping, types, approval banners, and people summary strip. */
import type { ReactNode } from 'react'
import {
  CATEGORY_HUES, categoryHueOf, ConfirmDialog, IconCheckCircleOutlineRegular, IconGaugeOutlineRegular,
  IconGoalOutlineRegular, IconShieldCheckOutlineRegular, IconUsersOutlineRegular, IconWarningOutlineRegular,
  Skeleton, Tag, kit, type CategoryHue,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { GoalFields, GoalHealth, GoalKeyResultEntity } from './entity.ts'
import { IconCircleDot, IconCreditCard, IconRocket } from './icons.tsx'
import type { GoalCardHealth, GoalPace, GoalsTranslate } from './model.ts'
import type { GoalPersonOption } from './NewGoalDialog.tsx'
import css from './Goals.module.css'

/** One linked project summary shown on the Goals overview and Goal detail page. */
export interface GoalProjectInfo {
  readonly id: string
  readonly name: string
  readonly active: boolean
  readonly lead?: string | undefined
  readonly done: number
  readonly total: number
  readonly state: 'running' | 'blocked' | 'waiting' | 'done'
}

/** One active task belonging to a goal's linked project. */
export interface GoalTaskInfo {
  readonly id: string
  readonly title: string
  readonly project: string
  readonly status: 'backlog' | 'todo' | 'progress' | 'review' | 'done'
  readonly assignee?: string | undefined
  readonly blocked?: boolean | undefined
}

/** One pending approval banner targeting a goal. */
export interface GoalApprovalItem {
  readonly id: string
  readonly title: string
  readonly goalId?: string | undefined
  readonly actorName: string
  readonly actorId?: string | undefined
  readonly actorAvatar?: string | undefined
}

/** One activity log entry shown on the Goal detail page. */
export interface GoalActivityItem {
  /** A tool wrote the entry under a human principal without a bound resident. */
  readonly agentAuthored?: true | undefined
  /** Member on whose behalf an agent performed the action. */
  readonly forMember?: string | undefined
  readonly id: string
  readonly actorId: string
  readonly text: string
  readonly at: number
  readonly pending?: boolean | undefined
  readonly loadError?: boolean | undefined
}

/** One change a person makes to a goal. A new owner leaves the participants list. */
export type GoalEdit = Readonly<
  | { title: string }
  | { desc: string }
  | { confidence: GoalHealth }
  | { owner: string | null; people: readonly string[] }
  | { people: readonly string[] }
  | { start: string }
  | { end: string }
  | { done: boolean }
>

/** One change a person makes to a key result, optionally recording a history note. */
export type KeyResultEdit = Readonly<
  | { name: string }
  | { current: number; note?: string | undefined }
  | { target: number }
  | { note: string }
>

/** Actions invoked on a single goal from the Overview or Goal detail page. */
export interface GoalPeekOps {
  readonly updateGoal: (edit: GoalEdit) => void
  readonly updateKr: (kr: GoalKeyResultEntity, edit: KeyResultEdit) => void
  readonly addKr: (name: string, start: number, target: number, unit: string) => void
  readonly deleteKr: (kr: string, name: string) => void
  readonly moveKr: (kr: string, by: -1 | 1) => void
  /** Post or draft a check-in; resolves `false` when it was refused. */
  readonly postCheckIn: (health: GoalHealth, text: string, draft?: boolean) => Promise<boolean>
  readonly publishCheckIn: (checkin: string) => void
  readonly discardCheckIn: (checkin: string) => void
  readonly deleteCheckIn: (checkin: string) => void
  readonly linkProject: (project: string, name: string) => void
  readonly unlinkProject: (project: string, name: string) => void
  readonly createAndLinkProject: (name: string) => void
  readonly duplicate: () => void
  readonly toggleArchive: () => void
  readonly requestDelete: () => void
  readonly openAgentSession?: ((agentId: string | undefined) => void) | undefined
}

const HEALTH_TONE: Record<GoalCardHealth, 'success' | 'warning' | 'danger'> = {
  on: 'success',
  risk: 'warning',
  off: 'danger',
  done: 'success',
}

/** Subjects a goal title can name, each with its own glyph and hue so that neighbouring goals stay easy to tell apart. */
const SUBJECTS: readonly { readonly words: RegExp; readonly hue: CategoryHue; readonly icon: ReactNode }[] = [
  { words: /ship|launch|release|v\d|2\.0|发布|上线/u, hue: 'violet', icon: <IconRocket size={16} /> },
  { words: /book|finance|pric|revenue|budget|invoice|cost|账|财务|定价|营收/u, hue: 'emerald', icon: <IconCreditCard size={16} /> },
  { words: /build|\bci\b|minute|fast|latency|speed|perf|构建|速度|耗时|分钟/u, hue: 'indigo', icon: <IconGaugeOutlineRegular size={16} /> },
  { words: /activat|onboard|user|customer|member|retention|激活|用户|客户/u, hue: 'sky', icon: <IconUsersOutlineRegular size={16} /> },
  { words: /secur|uptime|reliab|audit|safe|安全|稳定/u, hue: 'teal', icon: <IconShieldCheckOutlineRegular size={16} /> },
]

/** Hues for goals without a known subject; orange and rose stay reserved for goals that need help. */
const CALM_HUES = CATEGORY_HUES.filter(hue => hue !== 'orange' && hue !== 'rose')

/**
 * Pick a consistent category hue and glyph for a goal tile and chart.
 * @param goal - goal id, title, state, and archive flag.
 * @param needsHelp - whether the goal is behind plan or flagged at-risk/off-track.
 * @param health - display health.
 * @returns category hue and 18px icon element.
 */
export function goalVisualOf(
  goal: Pick<GoalFields, 'title' | 'state' | 'archived'> & { readonly id: string },
  needsHelp: boolean,
  health: GoalCardHealth | undefined,
): { readonly hue: CategoryHue; readonly icon: ReactNode } {
  const title = goal.title.toLowerCase()
  const subject = SUBJECTS.find(entry => entry.words.test(title))
  const icon = subject?.icon ?? <IconGoalOutlineRegular size={16} />
  if (goal.archived === true) return { hue: 'slate', icon }
  if (goal.state === 'achieved') return { hue: 'emerald', icon }
  if (needsHelp) return { hue: health === 'off' ? 'rose' : 'orange', icon }
  return { hue: subject?.hue ?? CALM_HUES[CATEGORY_HUES.indexOf(categoryHueOf(goal.id)) % CALM_HUES.length] ?? 'indigo', icon }
}

/**
 * Render the health badge for a goal or check-in.
 * @param props - translator and display health (`undefined` when unassessed).
 * @returns the Tag element.
 */
export function HealthBadge({ t, health }: { readonly t: GoalsTranslate; readonly health: GoalCardHealth | undefined }): ReactNode {
  if (health === undefined) return <Tag>{t('health.unassessed')}</Tag>
  return <Tag tone={HEALTH_TONE[health]}>{t(`health.${health}`)}</Tag>
}

/**
 * Render a 6px status dot with neutral text (`12 behind plan`, `7 ahead`, `On plan`).
 * @param props - dot tone and localized label.
 * @returns status indicator element.
 */
export function PaceStatus({ dot, text }: { readonly dot: GoalPace['dot']; readonly text: string }): ReactNode {
  return (
    <span className={css.paceStatus}>
      <span className={css.paceDot} data-dot={dot} aria-hidden="true" />
      <span>{text}</span>
    </span>
  )
}

/**
 * Render the status glyph for a linked project.
 * @param props - derived project state.
 * @returns the 14px status icon.
 */
export function ProjectGlyph({ state }: { readonly state: GoalProjectInfo['state'] }): ReactNode {
  if (state === 'done') return <span className={css.glyphDone}><IconCheckCircleOutlineRegular size={14} /></span>
  if (state === 'blocked') return <span className={css.glyphDanger}><IconWarningOutlineRegular size={14} /></span>
  if (state === 'waiting') return <span className={css.glyphWarn}><IconWarningOutlineRegular size={14} /></span>
  return <span className={css.glyphInfo}><IconCircleDot size={14} /></span>
}

/**
 * Render pending approval banners for goals.
 * @param props - approvals list and optional goal filter.
 * @returns up to 1 banner for the overview or up to 3 for a goal page.
 */
export function GoalBanners({
  approvals,
  goalId,
}: {
  readonly approvals: readonly GoalApprovalItem[]
  readonly goalId?: string | undefined
}): ReactNode {
  const matched = goalId === undefined ? approvals : approvals.filter(item => item.goalId === goalId)
  if (matched.length === 0) return null
  return (
    <div className={css.banners}>
      {matched.slice(0, goalId === undefined ? 1 : 3).map(item => (
        <kit.ApprovalBanner
          key={item.id}
          itemId={item.id}
          actor={{
            name: item.actorName,
            avatar: (
              <kit.PersonAvatar
                id={item.actorId}
                kind="agent"
                name={item.actorName}
                avatar={item.actorAvatar}
                size={20}
                presence
              />
            ),
          }}
          text={item.title}
        />
      ))}
    </div>
  )
}

/**
 * Render the avatars of a goal's owner and participants with a localized summary label.
 * @param props - owner id, participant ids, lookup callbacks, translator, and avatar size.
 * @returns people strip element.
 */
export function PeopleStrip({
  ownerId,
  peopleIds,
  personOf,
  nameOf,
  t,
  size = 22,
}: {
  readonly ownerId: string | null
  readonly peopleIds: readonly string[]
  readonly personOf: (id: string | null | undefined) => GoalPersonOption | undefined
  readonly nameOf: (id: string | null | undefined) => string
  readonly t: GoalsTranslate
  readonly size?: number | undefined
}): ReactNode {
  const ordered = [
    ...(ownerId === null ? [] : [ownerId]),
    ...peopleIds.filter(id => id !== ownerId),
  ]
  if (ordered.length === 0) {
    return <span className={css.metaMuted}>{t('owner.none')}</span>
  }
  const leadId = ordered[0] ?? null
  const leadName = nameOf(leadId)
  const restCount = ordered.length - 1
  const summary = restCount <= 0
    ? leadName
    : restCount === 1
      ? t('people.andOne', { name: leadName })
      : t('people.andMore', { name: leadName, count: restCount })

  return (
    <span className={css.peopleStrip} aria-label={t('participants.label')}>
      <span className={css.avatarRow}>
        {ordered.slice(0, 4).map((id) => {
          const person = personOf(id)
          return (
            <kit.PersonAvatar
              key={id}
              id={id}
              kind={person?.kind ?? 'human'}
              name={nameOf(id)}
              avatar={person?.avatar}
              size={size}
            />
          )
        })}
      </span>
      <span className={`${css.metaMuted} ${css.trunc}`}>{summary}</span>
    </span>
  )
}

/**
 * Render the Overview loading skeleton matching final Hero, Cards, and Bottom section heights.
 * @param props - localized loading label.
 * @returns loading skeleton element.
 */
export function GoalsLoadingSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <div className={css.skeletonWrap} role="status" aria-busy="true" aria-label={label}>
      <div className={css.skeletonBar}>
        <Skeleton width={200} height={28} />
        <span className={css.grow} />
        <Skeleton width={240} height={28} />
      </div>
      <Skeleton height={240} />
      <div className={css.cardsGrid}>
        <Skeleton height={248} />
        <Skeleton height={248} />
        <Skeleton height={248} />
      </div>
      <div className={css.bottomSplit}>
        <Skeleton height={140} />
        <Skeleton height={140} />
      </div>
    </div>
  )
}

/**
 * Render the delete confirmation dialog for a goal, upgrading to force-unlink when linked projects block deletion.
 * @param props - translator, target goal, active bindings, and close/confirm callbacks.
 * @returns confirm dialog element.
 */
export function GoalDeleteDialog({
  t, goal, bindings, onClose, onConfirm,
}: {
  readonly t: GoalsTranslate
  readonly goal: Pick<GoalFields, 'title' | 'krs' | 'checkins' | 'projects'>
  readonly bindings: readonly string[] | undefined
  readonly onClose: () => void
  readonly onConfirm: () => void
}): ReactNode {
  return (
    <ConfirmDialog
      danger
      title={bindings === undefined ? t('delete.title', { title: goal.title }) : t('delete.inUseTitle', { title: goal.title })}
      confirmLabel={bindings === undefined ? t('delete') : t('delete.forceConfirm')}
      cancelLabel={t('cancel')}
      closeLabel={t('close')}
      onClose={onClose}
      onConfirm={onConfirm}
    >
      {bindings === undefined ? (
        <>
          <p className={css.confirmLead}>{t('delete.lead')}</p>
          <ul className={css.confirmItems}>
            <li>{t('delete.itemKrs', { krs: goal.krs.length, checkins: goal.checkins.length })}</li>
            <li>{t('delete.itemProjects', { projects: goal.projects.length })}</li>
          </ul>
        </>
      ) : (
        <>
          <p className={css.confirmLead}>{t('delete.inUseLead')}</p>
          <ul className={css.confirmItems}>{bindings.map(label => <li key={label}>{label}</li>)}</ul>
        </>
      )}
    </ConfirmDialog>
  )
}
