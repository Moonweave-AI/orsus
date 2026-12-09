/**
 * Icon set for ds components: real product icons re-exported under friendly names (outline icons are drawn
 * at 1.5px through a global rule on svg[stroke-width='1']) plus missing glyphs drawn on a 24 viewBox with
 * the same round-cap 1.5px outline style. Everything inherits currentColor.
 */
import type { ReactNode } from 'react'
import type { IconProps } from '@prim/icons/props.ts'
import {
  IconArchiveOutlineRegular, IconCheckCircleOutlineRegular, IconCheckOutlineRegular, IconChevronDownOutlineRegular,
  IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconChevronUpOutlineRegular, IconChevronsUpDownOutlineRegular,
  IconClockOutlineRegular, IconCloseOutlineRegular, IconCopyOutlineRegular, IconDarkOutlineRegular, IconDownloadOutlineRegular,
  IconEditOutlineRegular, IconEllipsisOutlineRegular, IconFollowsystemOutlineRegular, IconGlobeOutlineRegular,
  IconInfoOutlineRegular, IconLightOutlineRegular, IconLinkOutlineRegular, IconPanelLeftOutlineRegular, IconPauseOutlineRegular,
  IconPinOutlineRegular, IconPlayOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular,
  IconSendOutlineRegular, IconSettingsOutlineRegular, IconShieldOutlineRegular, IconSparkleRegular, IconTrashOutlineRegular,
  IconUnarchiveOutlineRegular, IconUserOutlineRegular, IconWarningOutlineRegular, IconWarningTriangleOutlineRegular,
  IconPaperclipOutlineRegular, IconMicrophoneOutlineRegular, IconCloseCircleFillRegular, IconCheckCircleFillRegular,
} from '@prim/icons/index.tsx'

export type { IconProps }

/* Real product icons, friendly names. */
export const IconCheck = IconCheckOutlineRegular
export const IconCheckCircle = IconCheckCircleOutlineRegular
export const IconCheckCircleFill = IconCheckCircleFillRegular
export const IconClose = IconCloseOutlineRegular
export const IconCloseCircleFill = IconCloseCircleFillRegular
export const IconChevronDown = IconChevronDownOutlineRegular
export const IconChevronUp = IconChevronUpOutlineRegular
export const IconChevronLeft = IconChevronLeftOutlineRegular
export const IconChevronRight = IconChevronRightOutlineRegular
export const IconChevronsUpDown = IconChevronsUpDownOutlineRegular
export const IconPlus = IconPlusOutlineRegular
export const IconSearch = IconSearchOutlineRegular
export const IconMore = IconEllipsisOutlineRegular
export const IconSettings = IconSettingsOutlineRegular
export const IconInfo = IconInfoOutlineRegular
export const IconAlert = IconWarningTriangleOutlineRegular
export const IconAlertCircle = IconWarningOutlineRegular
export const IconTrash = IconTrashOutlineRegular
export const IconEdit = IconEditOutlineRegular
export const IconCopy = IconCopyOutlineRegular
export const IconRefresh = IconRefreshOutlineRegular
export const IconLink = IconLinkOutlineRegular
export const IconDownload = IconDownloadOutlineRegular
export const IconPlay = IconPlayOutlineRegular
export const IconPause = IconPauseOutlineRegular
export const IconClock = IconClockOutlineRegular
export const IconArchive = IconArchiveOutlineRegular
export const IconRestore = IconUnarchiveOutlineRegular
export const IconGlobe = IconGlobeOutlineRegular
export const IconUser = IconUserOutlineRegular
export const IconSparkle = IconSparkleRegular
export const IconSidebar = IconPanelLeftOutlineRegular
export const IconPin = IconPinOutlineRegular
export const IconSend = IconSendOutlineRegular
export const IconShield = IconShieldOutlineRegular
export const IconPaperclip = IconPaperclipOutlineRegular
export const IconMic = IconMicrophoneOutlineRegular
export const IconSun = IconLightOutlineRegular
export const IconMoon = IconDarkOutlineRegular
export const IconMonitor = IconFollowsystemOutlineRegular

/** Draw a 24-viewBox outline icon from path markup. */
function draw(name: string, shapes: ReactNode, fill = false) {
  const Icon = ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={fill ? 'currentColor' : 'none'} stroke={fill ? 'none' : 'currentColor'}
      strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true" data-icon={name}>
      {shapes}
    </svg>
  )
  Icon.displayName = `Icon_${name}`
  return Icon
}

export const IconHome = draw('home', <path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />)
export const IconInbox = draw('inbox', <><path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" /></>)
export const IconCalendar = draw('calendar', <><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>)
export const IconChat = draw('chat', <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22z" />)
export const IconOrg = draw('org', <><rect x="9" y="2" width="6" height="6" rx="1" /><rect x="2" y="16" width="6" height="6" rx="1" /><rect x="16" y="16" width="6" height="6" rx="1" /><path d="M5 16v-2a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v2M12 8v5" /></>)
export const IconUsers = draw('users', <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></>)
export const IconBriefcase = draw('briefcase', <><rect x="2" y="7" width="20" height="14" rx="2" /><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" /></>)
export const IconTarget = draw('target', <><circle cx="12" cy="12" r="10" /><circle cx="12" cy="12" r="6" /><circle cx="12" cy="12" r="2" /></>)
export const IconZap = draw('zap', <path d="M13 2 3 14h9l-1 8 10-12h-9z" />)
export const IconRadar = draw('radar', <><path d="M19.07 4.93A10 10 0 0 0 6.99 3.34M4 6h.01M2.29 9.62A10 10 0 1 0 21.31 8.35M16.24 7.76A6 6 0 1 0 8.23 16.67M12 18h.01M17.99 11.66A6 6 0 0 1 15.77 16.67" /><circle cx="12" cy="12" r="2" /><path d="m13.41 10.59 5.66-5.66" /></>)
export const IconChart = draw('chart', <><path d="M3 3v16a2 2 0 0 0 2 2h16" /><path d="M7 16v-5M12 16V7M17 16v-3" /></>)
export const IconPuzzle = draw('puzzle', <path d="M4 8h3.5a2.5 2.5 0 1 1 5 0H16a1 1 0 0 1 1 1v3.5a2.5 2.5 0 1 1 0 5V20a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />)
export const IconBell = draw('bell', <><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></>)
export const IconFilter = draw('filter', <path d="M22 3H2l8 9.46V19l4 2v-8.54z" />)
export const IconSort = draw('sort', <><path d="m3 16 4 4 4-4M7 20V4M21 8l-4-4-4 4M17 4v16" /></>)
export const IconHistory = draw('history', <><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5M12 7v5l4 2" /></>)
export const IconLock = draw('lock', <><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></>)
export const IconKey = draw('key', <><circle cx="7.5" cy="15.5" r="5.5" /><path d="m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3" /></>)
export const IconMail = draw('mail', <><rect x="2" y="4" width="20" height="16" rx="2" /><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" /></>)
export const IconLogoGoogle = draw('logo-google', <path d="M20.5 12a8.5 8.5 0 1 1-2.5-6M20.5 12H12" />)
export const IconLogoGithub = draw('logo-github', <><path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.4 5.4 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" /><path d="M9 18c-4.51 2-5-2-7-2" /></>)
export const IconLogoApple = draw('logo-apple', <><path d="M12 7c-1-1.5-3.4-1.9-5-.5-2.4 2.1-1.8 6.8.4 10 .9 1.4 1.9 3 3.3 2.9 1.1-.1 1.6-.8 2.8-.8s1.6.8 2.8.8c1.5 0 2.5-1.7 3.3-3 .5-.8.8-1.5 1-2-2.2-.9-2.7-4-.6-5.4-1.1-1.4-2.6-1.8-3.8-1.7-1.1.1-1.8.7-2.4.7z" /><path d="M12 6c0-1.7.9-3 2.6-3.4" /></>)
export const IconGrip = draw('grip', <path d="M9 5h.01M9 12h.01M9 19h.01M15 5h.01M15 12h.01M15 19h.01" strokeWidth="2.6" />)
export const IconKanban = draw('kanban', <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M8 7v7M12 7v4M16 7v9" /></>)
export const IconTimeline = draw('timeline', <path d="M4 6h9M8 12h12M12 18h8" />)
export const IconGraph = draw('graph', <><circle cx="5" cy="6" r="2.5" /><circle cx="19" cy="6" r="2.5" /><circle cx="12" cy="18" r="2.5" /><path d="M7.5 6h9M6.3 8.2l4.4 7.6M17.7 8.2l-4.4 7.6" /></>)
export const IconFlag = draw('flag', <path d="M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.3 2q2 0 3.1-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.5" />)
export const IconUpload = draw('upload', <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12" /></>)
export const IconArrowUp = draw('arrow-up', <path d="M12 19V5M5 12l7-7 7 7" />)
export const IconArrowDown = draw('arrow-down', <path d="M12 5v14M19 12l-7 7-7-7" />)
export const IconArrowRight = draw('arrow-right', <path d="M5 12h14M12 5l7 7-7 7" />)
export const IconMinus = draw('minus', <path d="M5 12h14" />)
export const IconBot = draw('bot', <><path d="M12 8V4H8" /><rect x="4" y="8" width="16" height="12" rx="2" /><path d="M2 14h2M20 14h2M15 13v2M9 13v2" /></>)
export const IconEye = draw('eye', <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>)
export const IconList = draw('list', <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />)
export const IconStar = draw('star', <path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z" />)
export const IconHatch = draw('hatch', <path d="M5 19 19 5M5 13l8-8M11 19l8-8" />)
export const IconMemory = draw('memory', <><path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" /><path d="M9 13a4.5 4.5 0 0 0 3-4" /><path d="M12 13h4" /><path d="M12 18h6a2 2 0 0 1 2 2v1" /><path d="M12 8h8" /><path d="M16 8V5a2 2 0 0 1 2-2" /><circle cx="16" cy="13" r=".8" /><circle cx="18" cy="3" r=".8" /><circle cx="20" cy="21" r=".8" /><circle cx="20" cy="8" r=".8" /></>)

/** Every named icon for the catalog: [display name, component]. */
export const iconCatalog: readonly (readonly [string, (p: IconProps) => ReactNode])[] = [
  ['home', IconHome], ['inbox', IconInbox], ['calendar', IconCalendar], ['chat', IconChat], ['org', IconOrg], ['users', IconUsers],
  ['briefcase', IconBriefcase], ['target', IconTarget], ['zap', IconZap], ['radar', IconRadar], ['chart', IconChart], ['puzzle', IconPuzzle],
  ['settings', IconSettings], ['bell', IconBell], ['filter', IconFilter], ['sort', IconSort], ['archive', IconArchive], ['restore', IconRestore],
  ['history', IconHistory], ['lock', IconLock], ['key', IconKey], ['mail', IconMail], ['google', IconLogoGoogle], ['github', IconLogoGithub],
  ['apple', IconLogoApple], ['sun', IconSun], ['moon', IconMoon], ['monitor', IconMonitor], ['grip', IconGrip], ['kanban', IconKanban],
  ['timeline', IconTimeline], ['graph', IconGraph], ['flag', IconFlag], ['clock', IconClock], ['play', IconPlay], ['pause', IconPause],
  ['link', IconLink], ['upload', IconUpload], ['download', IconDownload], ['search', IconSearch], ['plus', IconPlus], ['check', IconCheck],
  ['close', IconClose], ['chevron-down', IconChevronDown], ['more', IconMore], ['info', IconInfo], ['alert', IconAlert], ['trash', IconTrash],
  ['edit', IconEdit], ['copy', IconCopy], ['refresh', IconRefresh], ['user', IconUser], ['bot', IconBot], ['sparkle', IconSparkle],
  ['shield', IconShield], ['send', IconSend], ['arrow-up', IconArrowUp], ['arrow-down', IconArrowDown], ['arrow-right', IconArrowRight],
  ['eye', IconEye], ['list', IconList], ['star', IconStar], ['globe', IconGlobe], ['pin', IconPin], ['paperclip', IconPaperclip], ['memory', IconMemory],
]
