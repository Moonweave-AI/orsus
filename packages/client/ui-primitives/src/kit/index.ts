/** Shared UI kit primitives, exported as the `kit` namespace of the primitives package. */
export { IconButton } from '../IconButton.tsx'
export type { IconButtonProps } from '../IconButton.tsx'
export { Badge, Count } from './Badge.tsx'
export type { LabTone } from './Badge.tsx'
export { Chip } from './Chip.tsx'
export type { ChipProps } from './Chip.tsx'
export { Segmented } from './Segmented.tsx'
export type { SegmentedItem, SegmentedProps } from './Segmented.tsx'
export { Field } from './Field.tsx'
export { ErrorState } from '../ds/ErrorState.tsx'
export { Spin } from './Spin.tsx'
export type { LabForcedState, LabIcon } from './types.ts'
export { I, Tooltip } from './Icon.tsx'
export { Avatar, AvatarStack, PersonAvatar, hueAngleOf, initials, initialsOf } from '../ds/Avatar.tsx'
export type { AvState, AvatarProps, AvatarStackPerson, PersonAvatarProps } from '../ds/Avatar.tsx'
export {
  BOT_COLOR_PRESETS, BOT_PRESETS, Bot, botLook, BrandMark, encodeAvatarRef, encodeBotAvatar, isValidAvatarDigest,
  LabThemeContext, migrateLegacyAvatarSpec, parseAvatarRef, parseBotAvatar, renderSafeDeclarativeSvg, useLabTheme,
} from '../avatar/Bot.tsx'
export type {
  AvatarAssetRef, BotColorId, BotColorPreset, BotProps, BotShapeId, BotShapePreset, BotState, BrandMarkProps, LabTheme,
} from '../avatar/Bot.tsx'
export {
  ANIME_AVATAR_ATTRIBUTION, ANIME_AVATAR_LICENSE, ANIME_AVATAR_ROSTER, ANIME_SERIES, AnimeAvatar,
  getAnimeAvatarById, getAnimeSeriesByKey, hasSafeAnimeMarkup, isAnimeAvatarId, validateAnimeAvatarDef,
} from '../avatar/anime-avatar.tsx'
export type {
  AnimeActivity, AnimeAvatarDef, AnimeAvatarProps, AnimeLayers, AnimePalette, AnimeSeriesDef, AnimeSvgShape,
} from '../avatar/anime-avatar.tsx'
export { AgentAvatarPicker } from '../avatar/AgentAvatarPicker.tsx'
export { ORSUS_AGENT } from '../avatar/orsus-agent.ts'
export type { AgentAvatarPickerProps } from '../avatar/AgentAvatarPicker.tsx'
export { Input, Select } from './Input.tsx'
export type { InputProps, SelectProps } from './Input.tsx'
export { MenuItem } from './Menu.tsx'
export type { MenuItemProps } from './Menu.tsx'
export { Check, Switch } from './Switch.tsx'
export type { SwitchProps } from './Switch.tsx'
export { Slider } from './Slider.tsx'
export type { SliderProps } from './Slider.tsx'
export { SettingRow } from '../SettingRow.tsx'
export { SettingSection, SettingCard, SettingItem } from './SettingCard.tsx'
export type { SettingSectionProps, SettingCardProps, SettingItemProps } from './SettingCard.tsx'
export { useDragLift, useFlip, useIndicator } from './motion.ts'
export { cx } from './cx.ts'
export { openSessionWithPrompt } from './open-session.ts'
export type { OpenedSession, OpenSessionRequest, SessionOpenServiceName } from './open-session.ts'
export { IconArrowDown, IconArrowUp, StrokeIcon } from './icons.tsx'
export type { StrokeIconFrameProps, StrokeIconProps } from './icons.tsx'
export { crumbSource, deriveSource, knownReasonKey, mapStoreOutcome, mayPresent, memberGate, memberPage, MemberPageWait, MemberPageNotice, memberUnbound, optionalService, relativeAgeText, memberPageHelp } from './helpers.ts'
export type { CrumbSource, LabSource, MappedOutcome, MemberAccessSnapshot, MemberGateCopy, MemberPageHelp, MemberPageNoSpace, MemberPageOptions, MemberPageNoticeProps, MemberServices, NoSpaceReason, StoreResultLike } from './helpers.ts'
export * from './shared/index.ts'
export { activityOfWork, getLiveWork, setLiveWork, subscribeLiveWork, useLiveWork } from './live-work.ts'
export type { LiveActivity, LiveSession, LiveTask, LiveWork } from './live-work.ts'
