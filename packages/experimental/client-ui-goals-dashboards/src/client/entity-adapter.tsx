/**
 * Polymorphic Tier 1/2/3 entity adapter for `goal` entities registered on `ctx.entityRegistry`.
 * @module @moonweaveai/cantilune-experimental-client-ui-goals-dashboards/client/entity-adapter
 */

import type { ReactNode } from 'react'
import type {
  EntityAdapter,
  EntityRegistryService,
  EntityRenderProps,
  EntitySearchCandidate,
  EntitySnapshot,
} from '@moonweaveai/cantilune-client-ui-entity-surface/client'
import {
  EntityEmbedShell,
  EntityHoverFrame,
  type EntityStatusTone,
} from '@moonweaveai/cantilune-client-ui-primitives'
import type { WorkspaceState, WorkspaceStore } from '@moonweaveai/cantilune-experimental-client-workspace-store/client'
import type { GoalFields, GoalKeyResultEntity } from '../goals/entity.ts'
import type { GoalCardHealth, GoalsTranslate } from '../goals/model.ts'
import { fmtNumber, goalFraction, goalHealth, isLive, keyResultFraction } from '../goals/model.ts'
import css from './entity-adapter.module.css'

/** One goal record with its id. */
type GoalEntity = GoalFields & { readonly id: string }

/** Dependencies for registering the Goals entity adapter. */
export interface GoalEntityAdapterOptions {
  readonly store: WorkspaceStore
  readonly t: GoalsTranslate
  readonly openGoalsPanel: () => void
}

const HOVER_KR_LIMIT = 3
const EMBED_KR_LIMIT = 5

function healthToTone(health: GoalCardHealth): EntityStatusTone {
  switch (health) {
    case 'on':
    case 'done':
      return 'success'
    case 'risk':
      return 'warning'
    case 'off':
      return 'danger'
  }
}

function toneFillClass(tone: EntityStatusTone): string {
  if (tone === 'success') return `${css.fill ?? ''} ${css.fill_success ?? ''}`
  if (tone === 'warning') return `${css.fill ?? ''} ${css.fill_warning ?? ''}`
  if (tone === 'danger') return `${css.fill ?? ''} ${css.fill_danger ?? ''}`
  return css.fill ?? ''
}

function toneBadgeClass(tone: EntityStatusTone): string {
  if (tone === 'success') return `${css.toneBadge ?? ''} ${css.tone_success ?? ''}`
  if (tone === 'warning') return `${css.toneBadge ?? ''} ${css.tone_warning ?? ''}`
  if (tone === 'danger') return `${css.toneBadge ?? ''} ${css.tone_danger ?? ''}`
  return css.toneBadge ?? ''
}

function ownerNameOf(state: WorkspaceState, ownerId: string | null): string | undefined {
  if (ownerId === null || ownerId === '') return undefined
  const kinds = state.kinds as Readonly<Record<string, { readonly items?: readonly Record<string, unknown>[] } | undefined>>
  const people = kinds['person']?.items ?? []
  for (const row of people) {
    if (row['id'] === ownerId && typeof row['name'] === 'string' && row['name'].trim() !== '') {
      return row['name']
    }
  }
  return ownerId
}

function matchesQuery(query: string, fields: readonly (string | undefined)[]): boolean {
  const needle = query.trim().toLowerCase()
  if (needle === '') return true
  return fields.some(field => field !== undefined && field.toLowerCase().includes(needle))
}

function isGoalEntity(value: unknown): value is GoalEntity {
  if (value === null || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  return typeof rec['id'] === 'string'
    && typeof rec['title'] === 'string'
    && typeof rec['state'] === 'string'
    && Array.isArray(rec['krs'])
}

function GoalCardBody({
  goal,
  t,
  maxKrs,
  showValues,
}: {
  readonly goal: GoalEntity
  readonly t: GoalsTranslate
  readonly maxKrs: number
  readonly showValues: boolean
}): ReactNode {
  const health = goalHealth(goal)
  const tone = healthToTone(health)
  const percent = Math.round(goalFraction(goal) * 100)
  const pctLabel = t('progress', { percent })
  const desc = goal.desc?.trim()
  const visibleKrs = goal.krs.slice(0, maxKrs)
  const overflow = goal.krs.length - visibleKrs.length

  return (
    <div className={css.body}>
      {desc !== undefined && desc !== '' && <p className={css.desc}>{desc}</p>}
      <div className={css.summaryRow}>
        <span className={toneBadgeClass(tone)}>{t(`health.${health}`)}</span>
        <span className={css.track} aria-hidden="true">
          <span className={toneFillClass(tone)} style={{ width: `${percent}%` }} />
        </span>
        <span className={css.pct}>{pctLabel}</span>
      </div>
      {visibleKrs.length === 0 ? (
        <p className={css.krEmpty}>{t('kr.noneShort')}</p>
      ) : (
        <div className={css.krList}>
          {visibleKrs.map((kr: GoalKeyResultEntity) => {
            const krPct = Math.round(keyResultFraction(kr) * 100)
            const metric = `${fmtNumber(kr.current)}/${fmtNumber(kr.target)}${kr.unit}`
            return (
              <div key={kr.id} className={css.krRow}>
                <span className={css.krName}>{kr.name}</span>
                <span className={css.krTrack} aria-hidden="true">
                  <span className={toneFillClass(tone)} style={{ width: `${krPct}%` }} />
                </span>
                {showValues && <span className={css.krMetric}>{metric}</span>}
                <span className={css.pct}>{t('progress', { percent: krPct })}</span>
              </div>
            )
          })}
          {overflow > 0 && (
            <p className={css.krOverflow}>
              {overflow === 1 ? t('kr.moreOne') : t('kr.more', { count: overflow })}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

function buildGoalSnapshot(store: WorkspaceStore, goal: GoalEntity, t: GoalsTranslate): EntitySnapshot {
  const health = goalHealth(goal)
  const tone = healthToTone(health)
  const percent = Math.round(goalFraction(goal) * 100)
  const badge = t('progress', { percent })
  const ownerName = ownerNameOf(store.getSnapshot(), goal.owner) ?? t('owner.none')
  const subtitleParts = [
    goal.archived === true ? t('group.archived') : undefined,
    t(`health.${health}`),
    ownerName,
  ].filter((part): part is string => part !== undefined && part !== '')
  const excerpt = goal.desc?.trim()
  return {
    status: goal.trashedAt !== undefined ? 'deleted' : 'ready',
    kind: 'goal',
    id: goal.id,
    title: goal.title.trim() || goal.id,
    subtitle: subtitleParts.join(' · '),
    badge,
    icon: 'goal',
    statusTone: tone,
    ...(excerpt === undefined || excerpt === '' ? {} : { excerpt }),
    data: goal,
  }
}

/**
 * Register the polymorphic `goal` entity adapter on `ctx.entityRegistry` with Tier 1 confidence/progress pill
 * snapshots, Tier 2 hover preview card, Tier 3 embed card, search, and panel navigation.
 * @param registry - client entity surface registry.
 * @param options - workspace store, localized Goals translator, and Goals panel opener.
 * @returns disposer unregistering the `goal` adapter.
 */
export function registerGoalEntityAdapter(
  registry: EntityRegistryService,
  options: GoalEntityAdapterOptions,
): () => void {
  const { store, t, openGoalsPanel } = options

  const readGoalView = () => store.getSnapshot().kinds.goal

  const adapter: EntityAdapter = {
    kind: 'goal',
    peek: (id) => {
      const view = readGoalView()
      const goal = view?.byId.get(id) ?? view?.items.find(item => item.id === id)
      return goal === undefined ? undefined : buildGoalSnapshot(store, goal, t)
    },
    subscribe: listener => store.subscribe(listener),
    search: (query, limit) => {
      const view = readGoalView()
      if (view === undefined) return []
      const state = store.getSnapshot()
      const out: EntitySearchCandidate[] = []
      for (const goal of view.items) {
        if (!isLive(goal)) continue
        const ownerName = ownerNameOf(state, goal.owner)
        const krNames = goal.krs.map(kr => kr.name)
        if (!matchesQuery(query, [goal.title, goal.desc, ownerName, goal.id, ...krNames])) continue
        const health = goalHealth(goal)
        const percent = Math.round(goalFraction(goal) * 100)
        out.push({
          kind: 'goal',
          id: goal.id,
          title: goal.title.trim() || goal.id,
          subtitle: [t(`health.${health}`), ownerName ?? t('owner.none')].join(' · '),
          badge: t('progress', { percent }),
          icon: 'goal',
        })
        if (out.length >= limit) break
      }
      return out
    },
    open: () => {
      openGoalsPanel()
    },
    renderHover: ({ snapshot }: EntityRenderProps): ReactNode => {
      if (snapshot.status !== 'ready' || !isGoalEntity(snapshot.data)) return undefined
      return (
        <EntityHoverFrame
          kind="goal"
          title={snapshot.title}
          subtitle={snapshot.subtitle}
          badge={snapshot.badge}
          statusTone={snapshot.statusTone}
          footer={<span>{t('hint.open')}</span>}
        >
          <GoalCardBody goal={snapshot.data} t={t} maxKrs={HOVER_KR_LIMIT} showValues={false} />
        </EntityHoverFrame>
      )
    },
    renderEmbed: ({ snapshot, open }: EntityRenderProps): ReactNode => {
      if (snapshot.status !== 'ready' || !isGoalEntity(snapshot.data)) return undefined
      return (
        <EntityEmbedShell
          kind="goal"
          title={snapshot.title}
          subtitle={snapshot.subtitle}
          badge={snapshot.badge}
          statusTone={snapshot.statusTone}
          onOpen={(event) => {
            event.preventDefault()
            open(event.metaKey || event.ctrlKey ? 'main' : 'peek')
          }}
        >
          <GoalCardBody goal={snapshot.data} t={t} maxKrs={EMBED_KR_LIMIT} showValues />
        </EntityEmbedShell>
      )
    },
  }

  return registry.register(adapter)
}
