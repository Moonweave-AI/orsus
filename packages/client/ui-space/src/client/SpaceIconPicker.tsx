/** Workspace icon choices use the product glyph library and native Unicode emoji. */
import { useState } from 'react'
import EmojiPicker, { Categories } from 'emoji-picker-react'
import { Button, Input, IconNewChatOutlineRegular, IconSearchOutlineRegular, IconGlobeOutlineRegular, IconSettingsOutlineRegular, IconPanelLeftOutlineRegular, IconEllipsisOutlineRegular, IconPlusOutlineRegular, IconCheckOutlineRegular, IconBranchOutlineRegular, IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconTriangleRightFillRegular, IconChevronUpOutlineRegular, IconCloseOutlineRegular, IconCloseFillRegular, IconCloseCircleFillRegular, IconCopyOutlineRegular, IconRefreshOutlineRegular, IconLikeOutlineRegular, IconLikeFillRegular, IconDislikeOutlineRegular, IconDislikeFillRegular, IconShareOutlineRegular, IconDeliverDocRegular, IconEditOutlineRegular, IconThinkOutlineRegular, IconAgentPresetOutlineRegular, IconBrowseOutlineRegular, IconContextInjectionOutlineRegular, IconLinkOutlineRegular, IconRightUpOutlineRegular, IconEnhanceOutlineRegular, IconTrashOutlineRegular, IconWarningOutlineRegular, IconCheckCircleFillRegular, IconWarningTriangleOutlineRegular, IconUserOutlineRegular, IconUsersOutlineRegular, IconPaperPlaneOutlineRegular, IconStopFillRegular, IconPaperclipOutlineRegular, IconLoadingOutlineRegular, IconDownloadOutlineRegular, IconPlayOutlineRegular, IconPauseOutlineRegular, IconFullscreenOutlineRegular, IconCodeOutlineRegular, IconCordisPluginOutlineRegular, IconApiOutlineRegular, IconPersonalizationOutlineRegular, IconProjectAddOutlineRegular, IconFolderOpenOutlineRegular, IconFolderOpenRegular, IconFolderCloseRegular, IconTreeCornerRegular, IconLightOutlineRegular, IconDarkOutlineRegular, IconFollowsystemOutlineRegular, IconDataOutlineRegular, IconDatabaseOutlineRegular, IconClockOutlineRegular, IconGaugeOutlineRegular, IconSendOutlineRegular, IconQueueOutlineRegular, IconChecklistOutlineRegular, IconListPenOutlineRegular, IconGoalOutlineRegular, IconSparkleRegular, IconInspectOutlineRegular, IconSkillOutlineRegular, IconQuestionOutlineRegular, IconInfoOutlineRegular, IconPluginPinwheelOutlineRegular, IconAlarmClockOutlineRegular, IconArchiveOutlineRegular, IconWrapLinesOutlineRegular, IconNowrapFillRegular, IconWrapFillRegular, IconCompareSplitOutlineRegular, IconPlanOutlineRegular, IconCompactOutlineRegular, IconShieldOutlineRegular, IconCheckCircleOutlineRegular, IconUnarchiveOutlineRegular, IconPinOutlineRegular, IconPinFillRegular, IconFlatListOutlineRegular, IconWorkspaceTreeOutlineRegular, IconChevronsUpDownOutlineRegular, IconArchiveOffOutlineRegular, IconArchiveCheckOutlineRegular, IconSlidersTwoOutlineRegular, IconMicrophoneOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceIconPicker.module.css'

const icons = {
  IconNewChatOutlineRegular,
  IconSearchOutlineRegular,
  IconGlobeOutlineRegular,
  IconSettingsOutlineRegular,
  IconPanelLeftOutlineRegular,
  IconEllipsisOutlineRegular,
  IconPlusOutlineRegular,
  IconCheckOutlineRegular,
  IconBranchOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
  IconTriangleRightFillRegular,
  IconChevronUpOutlineRegular,
  IconCloseOutlineRegular,
  IconCloseFillRegular,
  IconCloseCircleFillRegular,
  IconCopyOutlineRegular,
  IconRefreshOutlineRegular,
  IconLikeOutlineRegular,
  IconLikeFillRegular,
  IconDislikeOutlineRegular,
  IconDislikeFillRegular,
  IconShareOutlineRegular,
  IconDeliverDocRegular,
  IconEditOutlineRegular,
  IconThinkOutlineRegular,
  IconAgentPresetOutlineRegular,
  IconBrowseOutlineRegular,
  IconContextInjectionOutlineRegular,
  IconLinkOutlineRegular,
  IconRightUpOutlineRegular,
  IconEnhanceOutlineRegular,
  IconTrashOutlineRegular,
  IconWarningOutlineRegular,
  IconCheckCircleFillRegular,
  IconWarningTriangleOutlineRegular,
  IconUserOutlineRegular,
  IconUsersOutlineRegular,
  IconPaperPlaneOutlineRegular,
  IconStopFillRegular,
  IconPaperclipOutlineRegular,
  IconLoadingOutlineRegular,
  IconDownloadOutlineRegular,
  IconPlayOutlineRegular,
  IconPauseOutlineRegular,
  IconFullscreenOutlineRegular,
  IconCodeOutlineRegular,
  IconCordisPluginOutlineRegular,
  IconApiOutlineRegular,
  IconPersonalizationOutlineRegular,
  IconProjectAddOutlineRegular,
  IconFolderOpenOutlineRegular,
  IconFolderOpenRegular,
  IconFolderCloseRegular,
  IconTreeCornerRegular,
  IconLightOutlineRegular,
  IconDarkOutlineRegular,
  IconFollowsystemOutlineRegular,
  IconDataOutlineRegular,
  IconDatabaseOutlineRegular,
  IconClockOutlineRegular,
  IconGaugeOutlineRegular,
  IconSendOutlineRegular,
  IconQueueOutlineRegular,
  IconChecklistOutlineRegular,
  IconListPenOutlineRegular,
  IconGoalOutlineRegular,
  IconSparkleRegular,
  IconInspectOutlineRegular,
  IconSkillOutlineRegular,
  IconQuestionOutlineRegular,
  IconInfoOutlineRegular,
  IconPluginPinwheelOutlineRegular,
  IconAlarmClockOutlineRegular,
  IconArchiveOutlineRegular,
  IconWrapLinesOutlineRegular,
  IconNowrapFillRegular,
  IconWrapFillRegular,
  IconCompareSplitOutlineRegular,
  IconPlanOutlineRegular,
  IconCompactOutlineRegular,
  IconShieldOutlineRegular,
  IconCheckCircleOutlineRegular,
  IconUnarchiveOutlineRegular,
  IconPinOutlineRegular,
  IconPinFillRegular,
  IconFlatListOutlineRegular,
  IconWorkspaceTreeOutlineRegular,
  IconChevronsUpDownOutlineRegular,
  IconArchiveOffOutlineRegular,
  IconArchiveCheckOutlineRegular,
  IconSlidersTwoOutlineRegular,
  IconMicrophoneOutlineRegular,
}

/**
 * Render a saved glyph, emoji, or uploaded image without exposing its storage name.
 * @param props - stored icon and its requested visual size.
 * @returns the selected visual, or nothing for an absent icon.
 */
export function SpaceIconValue({ value, size = 20 }: { readonly value: string | null; readonly size?: number }) {
  if (value === null) return null
  if (value.startsWith('icon:')) {
    const name = value.slice(5)
    const entry = Object.entries(icons).find(([key]) => key === name)
    if (entry === undefined) return null
    const Glyph = entry[1]
    return <Glyph size={size} />
  }
  if (value.startsWith('data:image/') || /^https?:\/\//.test(value))
    return <img className={css.image} src={value} alt="" width={size} height={size} />
  if (/^[a-z][a-z0-9-]*$/.test(value))
    return <IconDeliverDocRegular size={size} />
  return <span className={css.emoji} style={{ fontSize: size }}>{value}</span>
}

/**
 * Choose a product glyph or a native emoji in a compact searchable picker.
 * @param props - current icon, localized copy, selection callback, and optional upload action.
 * @returns picker content suitable for the shared portaled Menu.
 */
export function SpaceIconPicker({ value, t, onChange, onUpload, emojiOnly = false }: {
  readonly value: string | null
  readonly t: SpaceTranslate
  readonly onChange: (value: string | null) => void
  readonly onUpload?: () => void
  /** Restrict insertion into text to Unicode emoji; omit icon replacement actions. */
  readonly emojiOnly?: boolean
}) {
  const [tab, setTab] = useState<'icons' | 'emoji'>(value !== null && !value.startsWith('icon:') ? 'emoji' : 'icons')
  const [query, setQuery] = useState('')
  return <div className={css.picker}>
    {!emojiOnly && <div className={css.tabs} role="tablist" aria-label={t('page.icon')}>
      <button type="button" role="tab" aria-selected={tab === 'emoji'} onClick={() => { setTab('emoji') }}>{t('agent.emoji')}</button>
      <button type="button" role="tab" aria-selected={tab === 'icons'} onClick={() => { setTab('icons') }}>{t('icon.glyphs')}</button>
      {onUpload ? <Button size="sm" variant="ghost" onClick={onUpload}>{t('page.upload')}</Button> : null}
      <Button size="sm" variant="ghost" disabled={value === null} onClick={() => { onChange(null) }}>{t('page.removeIcon')}</Button>
    </div>}
    {!emojiOnly && tab === 'icons' ? <>
      <Input autoFocus value={query} aria-label={t('picker.search')} placeholder={t('picker.search')}
        onChange={(event) => { setQuery(event.target.value) }} />
      <div className={css.grid} role="list" aria-label={t('icon.glyphs')}>
        {Object.entries(icons).filter(([name]) => name.toLowerCase().includes(query.toLowerCase())).map(([name, Glyph]) => (
          <button key={name} type="button" aria-label={t('icon.named', { name: name.replace(/^Icon|Outline|Fill|Regular/g, '') })}
            aria-pressed={value === `icon:${name}`} onClick={() => { onChange(`icon:${name}`) }}><Glyph size={23} /></button>
        ))}
      </div>
    </> : <EmojiPicker emojiStyle="native" width="100%" height={330} theme="auto" autoFocusSearch lazyLoadEmojis
      previewConfig={{ showPreview: false }} onEmojiClick={(choice) => { onChange(choice.emoji) }}
      categories={Object.values(Categories).filter(category => category !== Categories.CUSTOM).map(category => ({
        category, name: t(`icon.category.${category}`),
      }))}
      labels={{ searchPlaceholder: t('picker.search'), searchLabel: t('picker.search'), searchClear: t('icon.clear'),
        searchResultsNone: t('icon.noResults'), searchResultsOne: t('icon.one'), searchResultsMany: t('icon.many'),
        categoryNavigation: t('icon.categories'), reactions: t('agent.emoji'), expandReactions: t('icon.more'),
        loading: t('icon.loading'), loadingError: t('icon.failed'), retryLoading: t('editor.retry'),
        skinToneNeutral: t('icon.skin.neutral'), skinToneLight: t('icon.skin.light'), skinToneMediumLight: t('icon.skin.mediumLight'),
        skinToneMedium: t('icon.skin.medium'), skinToneMediumDark: t('icon.skin.mediumDark'), skinToneDark: t('icon.skin.dark') }} />}
  </div>
}
