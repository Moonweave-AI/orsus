/** Interactive avatar picker featuring the 40 character illustrations and 10 classic geometric bot presets. */
import { useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { Check, ChevronRight, Shuffle } from 'lucide-react'
import {
  ANIME_AVATAR_ATTRIBUTION,
  ANIME_AVATAR_LICENSE,
  ANIME_AVATAR_ROSTER,
  ANIME_SERIES,
  AnimeAvatar,
  getAnimeSeriesByKey,
  type AnimeAvatarDef,
} from './anime-avatar.tsx'
import {
  BOT_COLOR_PRESETS,
  BOT_PRESETS,
  Bot,
  botLook,
  encodeAvatarRef,
  encodeBotAvatar,
  useLabTheme,
  type BotColorId,
  type BotShapeId,
} from './Bot.tsx'
import { ACTIVITIES, ACTIVITY, AgentAvatar, AgentPresence, useReducedMotion, type Activity } from './Agent.tsx'
import { useLabT, type LabCopyKey } from '../kit/shared/copy.ts'
import css from '../kit/kit.module.css'
import { isComposingKey } from '../keyboard-composition.ts'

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

type PickerTab = 'anime' | 'classic'

function initialTab(value: string, animeSeat: AnimeAvatarDef | undefined): PickerTab {
  if (animeSeat !== undefined || value.trim().startsWith('v1:')) return 'anime'
  return 'classic'
}

/** Props of {@link AgentAvatarPicker}. */
export interface AgentAvatarPickerProps {
  /** Agent display name used for fallback hashing when `value` is empty. */
  readonly name: string
  /** Optional agent identifier for the live preview avatar. */
  readonly agentId?: string | undefined
  /** Persisted avatar ref (`v1:av01:<sha256>[:<tint>]`, legacy `<shape>:<color>`, or `""` for automatic). */
  readonly value: string
  /** Called whenever the user picks an avatar, tint, shuffle, or auto/reset. */
  readonly onChange: (next: string) => void
  /** Compact density for smaller modals such as Space Settings. */
  readonly compact?: boolean | undefined
}

/**
 * Tactile visual picker letting users select among 40 named character illustrations
 * (filterable by 9 ensemble series and searchable by name/series/ID/trait) or 10 classic geometric bots.
 * @param props - agent name, optional id, current avatar ref/spec, change callback, and density mode.
 * @returns the current avatar, searchable roster, geometric presets, tints and status preview.
 */
export function AgentAvatarPicker({ name, agentId, value, onChange, compact = false }: AgentAvatarPickerProps): ReactNode {
  const t = useLabT()
  const useZh = t('avatarUseZhLabels') === '中文'
  const theme = useLabTheme()
  const reduced = useReducedMotion()
  const seedName = name.trim() === '' ? 'Agent' : name.trim()
  const isAuto = value.trim() === ''
  const resolved = botLook(seedName, theme, isAuto ? undefined : value, agentId)
  // Before an agent exists its automatic look follows the name, so the preview shows that look explicitly.
  const previewAvatar = isAuto ? (agentId === undefined ? encodeBotAvatar(resolved.shapeId, resolved.colorId) : undefined) : value
  const [tab, setTab] = useState<PickerTab>(() => initialTab(value, resolved.animeSeat))
  const [seriesFilter, setSeriesFilter] = useState<string>('all')
  const [rosterQuery, setRosterQuery] = useState('')
  const [previewActivity, setPreviewActivity] = useState<Activity>('idle')
  const [previewLive, setPreviewLive] = useState(true)
  const [stateQuery, setStateQuery] = useState('')
  const [statesOpen, setStatesOpen] = useState(false)
  const statesId = useId()
  const seatButtonRefs = useRef<Partial<Record<string, HTMLButtonElement | null>>>({})
  const stateButtonRefs = useRef<Partial<Record<Activity, HTMLButtonElement | null>>>({})

  const rosterNeedle = rosterQuery.trim().toLowerCase()
  const filteredSeats = ANIME_AVATAR_ROSTER.filter((seat) => {
    if (seriesFilter !== 'all' && seat.series !== seriesFilter) return false
    if (rosterNeedle === '') return true
    const seriesMeta = getAnimeSeriesByKey(seat.series)
    return seat.assetId.toLowerCase().includes(rosterNeedle)
      || seat.seatId.toLowerCase().includes(rosterNeedle)
      || seat.nameEn.toLowerCase().includes(rosterNeedle)
      || seat.nameZh.toLowerCase().includes(rosterNeedle)
      || seat.series.toLowerCase().includes(rosterNeedle)
      || (seriesMeta?.labelZh.toLowerCase().includes(rosterNeedle) ?? false)
      || (seriesMeta?.labelEn.toLowerCase().includes(rosterNeedle) ?? false)
      || seat.traits.some(trait => trait.toLowerCase().includes(rosterNeedle))
  })
  const selectedSeatId = resolved.animeSeat?.kind === 'character' ? resolved.animeSeat.assetId : undefined
  const selectedInFilter = selectedSeatId !== undefined && filteredSeats.some(seat => seat.assetId === selectedSeatId)

  const stateNeedle = stateQuery.trim().toLowerCase()
  const filteredActivities = ACTIVITIES.filter((act) => {
    if (stateNeedle === '') return true
    return act.includes(stateNeedle) || t(ACTIVITY[act].labelKey).toLowerCase().includes(stateNeedle)
  })
  const activeInFilter = filteredActivities.includes(previewActivity)
  const isPortrait = resolved.animeSeat?.kind === 'character'
  const effectiveLive = previewLive && !reduced
  const [hoveredSeat, setHoveredSeat] = useState<string>()

  const emitAnimeSeat = (seat: AnimeAvatarDef, tintOverride?: BotColorId): void => {
    const tint = tintOverride ?? (seat.fallbackTint as BotColorId)
    onChange(encodeAvatarRef({ version: 1, assetId: seat.assetId, sha256: seat.sha256, fallbackTint: tint }))
  }

  const moveSeatSelection = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const buttons = seatButtonRefs.current
    const first = filteredSeats[0]
    if (first === undefined) return
    const top = buttons[first.assetId]?.offsetTop
    const secondRow = filteredSeats.findIndex(seat => buttons[seat.assetId]?.offsetTop !== top)
    const cols = secondRow > 0 ? secondRow : filteredSeats.length
    const column = index % cols
    let nextIndex: number | undefined
    switch (event.key) {
      case 'ArrowRight':
        nextIndex = (index + 1) % filteredSeats.length
        break
      case 'ArrowLeft':
        nextIndex = (index - 1 + filteredSeats.length) % filteredSeats.length
        break
      case 'ArrowDown':
        nextIndex = index + cols < filteredSeats.length ? index + cols : column
        break
      case 'ArrowUp':
        nextIndex = index >= cols ? index - cols : column + Math.floor((filteredSeats.length - column - 1) / cols) * cols
        break
      case 'Home':
        nextIndex = 0
        break
      case 'End':
        nextIndex = filteredSeats.length - 1
        break
      default:
        return
    }
    const nextSeat = filteredSeats[nextIndex]
    if (nextSeat === undefined) return
    event.preventDefault()
    emitAnimeSeat(nextSeat)
    seatButtonRefs.current[nextSeat.assetId]?.focus()
  }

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
    if (resolved.animeSeat !== undefined) {
      emitAnimeSeat(resolved.animeSeat, colorId)
      return
    }
    onChange(encodeBotAvatar(resolved.shapeId, colorId))
  }

  const shuffle = (): void => {
    if (tab === 'anime') {
      const pool = filteredSeats.filter(item => item.assetId !== selectedSeatId)
      const nextSeat = pool[Math.floor(Math.random() * pool.length)]
      if (nextSeat !== undefined) emitAnimeSeat(nextSeat)
      return
    }
    const shapeIdx = BOT_PRESETS.findIndex(item => item.id === resolved.shapeId)
    const colorIdx = BOT_COLOR_PRESETS.findIndex(item => item.id === resolved.colorId)
    const nextShapeOffset = Math.max(0, shapeIdx) + 1 + Math.floor(Math.random() * (BOT_PRESETS.length - 1))
    const nextColorOffset = Math.max(0, colorIdx) + 1 + Math.floor(Math.random() * (BOT_COLOR_PRESETS.length - 1))
    const nextShape = BOT_PRESETS[nextShapeOffset % BOT_PRESETS.length]
    const nextColor = BOT_COLOR_PRESETS[nextColorOffset % BOT_COLOR_PRESETS.length]
    if (nextShape === undefined || nextColor === undefined) return
    onChange(encodeBotAvatar(nextShape.id, nextColor.id))
  }

  const clearOnEscape = (event: KeyboardEvent<HTMLInputElement>, query: string, setQuery: (next: string) => void): void => {
    if (event.key === 'Escape' && !isComposingKey(event) && query !== '') {
      event.preventDefault()
      event.stopPropagation()
      event.nativeEvent.stopPropagation()
      setQuery('')
    }
  }

  const activeSeat = resolved.animeSeat
  return (
    <div
      className={css.avPicker}
      data-compact={compact ? 'true' : undefined}
      data-avatar-tab={tab}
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
          avatar={previewAvatar}
          size={compact ? 40 : 48}
          presence={previewActivity !== 'idle'}
        />
        <div className={css.avPickerMeta}>
          <span className={css.avPickerTitle}>{t('avatarTitle')}</span>
          <span className={css.avPickerSub}>
            {activeSeat === undefined
              ? t('avatarSubtitle')
              : `${activeSeat.seatId} · ${useZh ? activeSeat.nameZh : activeSeat.nameEn}`}
          </span>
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
            disabled={tab === 'anime' && filteredSeats.every(seat => seat.assetId === selectedSeatId)}
            onClick={shuffle}
            aria-label={t('avatarShuffle')}
          >
            <Shuffle size={12} aria-hidden="true" />
            <span>{t('avatarShuffle')}</span>
          </button>
        </div>
      </div>

      <div className={css.avPickerSection}>
        <div className={css.avPickerLabelRow}>
          <span className={css.avPickerLabel}>{t('avatarShape')}</span>
          <div className={css.avModeTabs} role="tablist" aria-label={t('avatarShape')}>
            <button
              type="button"
              role="tab"
              className={css.avModeTab}
              aria-selected={tab === 'anime'}
              onClick={() => { setTab('anime') }}
            >
              {t('avatarTabAnime')}
            </button>
            <button
              type="button"
              role="tab"
              className={css.avModeTab}
              aria-selected={tab === 'classic'}
              onClick={() => { setTab('classic') }}
            >
              {t('avatarTabClassic')}
            </button>
          </div>
        </div>
        {tab === 'anime' ? (
          <>
            <div className={css.avSeriesRow} role="group" aria-label={t('avatarSeriesFilterLabel')}>
              <button
                type="button"
                className={css.avSeriesChip}
                aria-pressed={seriesFilter === 'all'}
                onClick={() => { setSeriesFilter('all') }}
              >
                {`${t('avatarAllSeries')} ${String(ANIME_AVATAR_ROSTER.length)}`}
              </button>
              {ANIME_SERIES.map((item) => {
                const label = useZh ? item.labelZh : item.labelEn
                const count = ANIME_AVATAR_ROSTER.filter(seat => seat.series === item.key).length
                return (
                  <button
                    key={item.key}
                    type="button"
                    className={css.avSeriesChip}
                    data-series-chip={item.key}
                    aria-pressed={seriesFilter === item.key}
                    onClick={() => { setSeriesFilter(item.key) }}
                  >
                    {`${label} ${String(count)}`}
                  </button>
                )
              })}
            </div>
            <input
              type="search"
              className={css.avStateSearch}
              value={rosterQuery}
              aria-label={t('avatarSearchRoster')}
              placeholder={t('avatarSearchRoster')}
              onChange={(event) => { setRosterQuery(event.target.value) }}
              onKeyDown={(event) => { clearOnEscape(event, rosterQuery, setRosterQuery) }}
            />
            {filteredSeats.length === 0 ? (
              <p className={css.avStateEmpty} role="status">{t('avatarNoSeats')}</p>
            ) : (
              <div className={css.avAnimeGrid} role="radiogroup" aria-label={t('avatarRosterLabel')}>
                {filteredSeats.map((seat, index) => {
                  const selected = selectedSeatId === seat.assetId
                  const tabStop = selectedInFilter ? selected : index === 0
                  const displayName = useZh ? seat.nameZh : `${seat.nameEn} · ${seat.nameZh}`
                  const seriesName = ANIME_SERIES.filter(item => item.key === seat.series).map(item => useZh ? item.labelZh : item.labelEn).join('')
                  const label = `${seat.seatId} ${displayName} (${seriesName})`
                  return (
                    <button
                      key={seat.assetId}
                      ref={(node) => { seatButtonRefs.current[seat.assetId] = node }}
                      type="button"
                      role="radio"
                      className={css.avAnimeBtn}
                      data-anime-option={seat.assetId}
                      onPointerEnter={(event) => { if (event.pointerType === 'mouse') setHoveredSeat(seat.assetId) }}
                      onPointerLeave={() => { setHoveredSeat(undefined) }}
                      data-seat-id={seat.seatId}
                      aria-checked={selected}
                      aria-label={label}
                      tabIndex={tabStop ? 0 : -1}
                      title={label}
                      onClick={() => { emitAnimeSeat(seat) }}
                      onKeyDown={(event) => { moveSeatSelection(event, index) }}
                    >
                      <AnimeAvatar
                        seat={seat}
                        size={compact ? 46 : 54}
                        theme={theme}
                        activity={selected ? previewActivity : 'idle'}
                        live={effectiveLive && (selected || hoveredSeat === seat.assetId)}
                      />
                      <span className={css.avCharacterName} lang="ja">{seat.nameZh}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </>
        ) : (
          <div className={css.avShapeGrid} role="group" aria-label={t('avatarShape')}>
            {BOT_PRESETS.map((preset) => {
              const active = resolved.animeSeat === undefined && resolved.shapeId === preset.id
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
        )}
      </div>

      <div className={css.avPickerSection}>
        <div className={css.avPickerLabelRow}>
          <span className={css.avPickerLabel}>{t('avatarColor')}</span>
          <button
            type="button"
            className={css.avDisclosure}
            aria-expanded={statesOpen}
            aria-controls={statesOpen ? statesId : undefined}
            onClick={() => { setStatesOpen(open => !open) }}
          >
            {t('avatarPreviewStates')}
            <ChevronRight size={12} aria-hidden="true" />
          </button>
        </div>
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

      {statesOpen && (
        <div id={statesId} className={css.avPickerSection}>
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
            onKeyDown={(event) => { clearOnEscape(event, stateQuery, setStateQuery) }}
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
      )}

      {activeSeat !== undefined && (
        <div
          className={css.avLicenseRow}
          data-avatar-license={isPortrait ? ANIME_AVATAR_LICENSE : 'MIT'}
          data-avatar-sha256={activeSeat.sha256}
        >
          {isPortrait
            ? <span title={ANIME_AVATAR_ATTRIBUTION}>{t('avatarCharacterCredit')}</span>
            : <span>{t('avatarLicenseBadge', { license: 'MIT' })}</span>}
        </div>
      )}
    </div>
  )
}
