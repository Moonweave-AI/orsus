/** Interactive bot silhouette and dual-theme color picker for agent creation and configuration dialogs. */
import type { CSSProperties, ReactNode } from 'react'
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
import { AgentAvatar } from './Agent.tsx'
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
  const seedName = name.trim() === '' ? 'Agent' : name.trim()
  const isAuto = value.trim() === ''
  const resolved = botLook(seedName, theme, isAuto ? undefined : value)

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
    <div className={css.avPicker} data-compact={compact ? 'true' : undefined}>
      <div className={css.avPickerHead}>
        <AgentAvatar
          live
          agentId={agentId ?? 'avatar-picker-preview'}
          name={seedName}
          avatar={isAuto ? undefined : value}
          size={compact ? 40 : 48}
          presence={false}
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
    </div>
  )
}
