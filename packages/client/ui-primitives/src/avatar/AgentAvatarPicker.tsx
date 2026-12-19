/** Interactive bot silhouette and dual-theme color picker for agent creation and configuration dialogs. */
import { useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { Check, Shuffle } from 'lucide-react'
import {
  BOT_COLOR_PRESETS,
  BOT_PRESETS,
  Bot,
  botLook,
  encodeBotAvatar,
  useLabTheme,
  type BotColorId,
  type BotShapeId,
} from './Bot.tsx'
import { ACTIVITIES, ACTIVITY, AgentAvatar, AgentPresence, useReducedMotion, type Activity } from './Agent.tsx'
import { useLabT, type LabCopyKey } from '../kit/shared/copy.ts'
import css from '../kit/kit.module.css'

const SHAPE_LABEL_KEY: Record<BotShapeId, LabCopyKey> = {
  controller: 'avatarShapeController',
  barbell: 'avatarShapeBarbell',
  mug: 'avatarShapeMug',
  lightbulb: 'avatarShapeLightbulb',
  chat: 'avatarShapeChat',
  sprout: 'avatarShapeSprout',
  'watering-can': 'avatarShapeWateringCan',
  visor: 'avatarShapeVisor',
  orb: 'avatarShapeOrb',
  crown: 'avatarShapeCrown',
}

const COLOR_LABEL_KEY: Record<BotColorId, LabCopyKey> = {
  violet: 'avatarColorViolet',
  sky: 'avatarColorSky',
  teal: 'avatarColorTeal',
  amber: 'avatarColorAmber',
  lavender: 'avatarColorLavender',
  slate: 'avatarColorSlate',
  emerald: 'avatarColorEmerald',
  coral: 'avatarColorCoral',
  rose: 'avatarColorRose',
  indigo: 'avatarColorIndigo',
}

/** Props of {@link AgentAvatarPicker}. */
export interface AgentAvatarPickerProps {
  /** Agent display name used for fallback hashing when `value` is empty. */
  readonly name: string
  /** Optional agent identifier for the live preview avatar. */
  readonly agentId?: string | undefined
  /** Persisted avatar specification (`"<shape>:<color>"`), or `""` for automatic name-derived look. */
  readonly value: string
  /** Called whenever the user picks a silhouette, color, shuffle, or auto reset. */
  readonly onChange: (next: string) => void
  /** Compact density for smaller modals such as Space Settings. */
  readonly compact?: boolean | undefined
}

/**
 * Tactile visual picker letting users freely choose an agent's open-bot-avatar silhouette and dual-theme accent color.
 * @param props - agent name, optional id, current avatar spec, change callback, and density mode.
 * @returns the live preview card with silhouette tiles and color swatches.
 */
export function AgentAvatarPicker({ name, agentId, value, onChange, compact = false }: AgentAvatarPickerProps): ReactNode {
  const t = useLabT()
  const theme = useLabTheme()
  const reduced = useReducedMotion()
  const [previewActivity, setPreviewActivity] = useState<Activity>('idle')
  const [previewLive, setPreviewLive] = useState(true)
  const [stateQuery, setStateQuery] = useState('')
  const stateButtonRefs = useRef<Partial<Record<Activity, HTMLButtonElement | null>>>({})
  const seedName = name.trim() === '' ? 'Agent' : name.trim()
  const isAuto = value.trim() === ''
  const resolved = botLook(seedName, theme, isAuto ? undefined : value)
  const needle = stateQuery.trim().toLowerCase()
  const filteredActivities = ACTIVITIES.filter((act) => {
    if (needle === '') return true
    return act.includes(needle) || t(ACTIVITY[act].labelKey).toLowerCase().includes(needle)
  })
  const activeInFilter = filteredActivities.includes(previewActivity)
  const effectiveLive = previewLive && !reduced

  const moveStateSelection = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    let nextIndex: number | undefined
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        nextIndex = (index + 1) % filteredActivities.length
        break
      case 'ArrowLeft':
      case 'ArrowUp':
        nextIndex = (index - 1 + filteredActivities.length) % filteredActivities.length
        break
      case 'Home':
        nextIndex = 0
        break
      case 'End':
        nextIndex = filteredActivities.length - 1
        break
      default:
        return
    }
    const nextAct = filteredActivities[nextIndex]
    if (nextAct === undefined) return
    event.preventDefault()
    setPreviewActivity(nextAct)
    stateButtonRefs.current[nextAct]?.focus()
  }

  const pickShape = (shapeId: BotShapeId): void => {
    onChange(encodeBotAvatar(shapeId, resolved.colorId))
  }

  const pickColor = (colorId: BotColorId): void => {
    onChange(encodeBotAvatar(resolved.shapeId, colorId))
  }

  const shuffle = (): void => {
    const shapeIdx = BOT_PRESETS.findIndex(item => item.id === resolved.shapeId)
    const colorIdx = BOT_COLOR_PRESETS.findIndex(item => item.id === resolved.colorId)
    const nextShapeOffset = Math.max(0, shapeIdx) + 1 + Math.floor(Math.random() * (BOT_PRESETS.length - 1))
    const nextColorOffset = Math.max(0, colorIdx) + 1 + Math.floor(Math.random() * (BOT_COLOR_PRESETS.length - 1))
    const nextShape = BOT_PRESETS[nextShapeOffset % BOT_PRESETS.length]
    const nextColor = BOT_COLOR_PRESETS[nextColorOffset % BOT_COLOR_PRESETS.length]
    if (nextShape === undefined || nextColor === undefined) return
    onChange(encodeBotAvatar(nextShape.id, nextColor.id))
  }

  return (
    <div
      className={css.avPicker}
      data-compact={compact ? 'true' : undefined}
      data-preview-activity={previewActivity}
      data-preview-live={effectiveLive ? 'true' : 'false'}
      data-reduced-motion={reduced ? 'true' : undefined}
    >
      <div className={css.avPickerHead}>
        <AgentAvatar
          live={effectiveLive}
          activity={previewActivity}
          agentId={agentId ?? 'avatar-picker-preview'}
          name={seedName}
          avatar={isAuto ? undefined : value}
          size={compact ? 40 : 48}
          presence
        />
        <div className={css.avPickerMeta}>
          <span className={css.avPickerTitle}>{t('avatarTitle')}</span>
          <span className={css.avPickerSub}>{t('avatarSubtitle')}</span>
        </div>
        <div className={css.avPickerActs}>
          <button
            type="button"
            className={css.avPickerChip}
            data-active={isAuto ? 'true' : undefined}
            aria-pressed={isAuto}
            onClick={() => { onChange('') }}
          >
            {t('avatarAuto')}
          </button>
          <button
            type="button"
            className={css.avPickerChip}
            onClick={shuffle}
            aria-label={t('avatarShuffle')}
          >
            <Shuffle size={12} aria-hidden="true" />
            <span>{t('avatarShuffle')}</span>
          </button>
        </div>
      </div>

      <div className={css.avPickerSection}>
        <span className={css.avPickerLabel}>{t('avatarShape')}</span>
        <div className={css.avShapeGrid} role="group" aria-label={t('avatarShape')}>
          {BOT_PRESETS.map((preset) => {
            const active = resolved.shapeId === preset.id
            const label = t(SHAPE_LABEL_KEY[preset.id])
            return (
              <button
                key={preset.id}
                type="button"
                className={css.avShapeBtn}
                data-active={active ? 'true' : undefined}
                aria-label={label}
                aria-pressed={active}
                title={label}
                onClick={() => { pickShape(preset.id) }}
              >
                <Bot
                  name={seedName}
                  avatar={encodeBotAvatar(preset.id, resolved.colorId)}
                  size={compact ? 22 : 26}
                  live={false}
                />
              </button>
            )
          })}
        </div>
      </div>

      <div className={css.avPickerSection}>
        <span className={css.avPickerLabel}>{t('avatarColor')}</span>
        <div className={css.avColorRow} role="group" aria-label={t('avatarColor')}>
          {BOT_COLOR_PRESETS.map((preset) => {
            const active = resolved.colorId === preset.id
            const label = t(COLOR_LABEL_KEY[preset.id])
            const swatchColor = preset[theme]
            return (
              <button
                key={preset.id}
                type="button"
                className={css.avColorBtn}
                data-active={active ? 'true' : undefined}
                aria-label={label}
                aria-pressed={active}
                title={label}
                style={{ '--swatch': swatchColor } as CSSProperties}
                onClick={() => { pickColor(preset.id) }}
              >
                {active && <Check size={12} strokeWidth={2.5} aria-hidden="true" />}
              </button>
            )
          })}
        </div>
      </div>

      <div className={css.avPickerSection}>
        <div className={css.avStateHead}>
          <span className={css.avPickerLabel}>{t('avatarPreviewStates')}</span>
          {reduced && <span className={css.avReducedBadge}>{t('avatarReducedMotion')}</span>}
          <button
            type="button"
            className={css.avPickerChip}
            data-active={effectiveLive ? 'true' : undefined}
            aria-pressed={effectiveLive}
            disabled={reduced}
            onClick={() => { setPreviewLive(prev => !prev) }}
          >
            {t('avatarLiveMotion')}
          </button>
        </div>
        <input
          type="search"
          className={css.avStateSearch}
          value={stateQuery}
          aria-label={t('avatarSearchStates')}
          placeholder={t('avatarSearchStates')}
          onChange={(event) => { setStateQuery(event.target.value) }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && stateQuery !== '') {
              event.preventDefault()
              event.stopPropagation()
              event.nativeEvent.stopPropagation()
              setStateQuery('')
            }
          }}
        />
        {filteredActivities.length === 0 ? (
          <p className={css.avStateEmpty} role="status">{t('avatarNoStates')}</p>
        ) : (
          <div className={css.avStateGrid} role="radiogroup" aria-label={t('avatarPreviewStates')}>
            {filteredActivities.map((act, index) => {
              const selected = previewActivity === act
              const label = t(ACTIVITY[act].labelKey)
              const tabStop = activeInFilter ? selected : index === 0
              return (
                <button
                  key={act}
                  ref={(node) => { stateButtonRefs.current[act] = node }}
                  type="button"
                  role="radio"
                  className={css.avStateBtn}
                  data-state-option={act}
                  aria-checked={selected}
                  tabIndex={tabStop ? 0 : -1}
                  title={label}
                  onClick={() => { setPreviewActivity(act) }}
                  onKeyDown={(event) => { moveStateSelection(event, index) }}
                >
                  <AgentPresence activity={act} animated={false} decorative size={8} />
                  <span className={css.avStateBtnText}>{label}</span>
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
