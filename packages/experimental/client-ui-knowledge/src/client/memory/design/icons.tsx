/**
 * Unified 24x24 Lucide stroke icon primitives shared between DOM UI and the Canvas 2D Knowledge Graph.
 */

import type { CSSProperties, ReactElement } from 'react'

/** Canonical icon names used across the Memory workspace and Graph nodes. */
export type MemoryIconName =
  | 'brain-circuit'
  | 'search'
  | 'layers'
  | 'pin'
  | 'inbox'
  | 'folder'
  | 'settings'
  | 'panel-left-close'
  | 'panel-left-open'
  | 'panel-right'
  | 'book-open'
  | 'sliders-horizontal'
  | 'clock'
  | 'workflow'
  | 'user'
  | 'folder-kanban'
  | 'bot'
  | 'doc'
  | 'network'
  | 'list'
  | 'crosshair'
  | 'git-branch'
  | 'filter'
  | 'archive'
  | 'history'
  | 'link-2'
  | 'more-horizontal'
  | 'plus'
  | 'minus'
  | 'maximize-2'
  | 'minimize-2'
  | 'scan'
  | 'trash-2'
  | 'pencil'
  | 'git-merge'
  | 'download'
  | 'refresh-cw'
  | 'check'
  | 'chevron-right'
  | 'chevron-down'
  | 'x'
  | 'arrow-left'
  | 'pause'
  | 'play'
  | 'rotate-ccw'
  | 'sparkles'
  | 'arrow-up-down'
  | 'expand'
  | 'shield-check'
  | 'globe'
  | 'code'
  | 'database'
  | 'check-square'
  | 'message-square'
  | 'target'

type SvgPrimitive =
  | { readonly t: 'path'; readonly d: string }
  | { readonly t: 'circle'; readonly cx: number; readonly cy: number; readonly r: number }
  | { readonly t: 'rect'; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly rx?: number }
  | { readonly t: 'line'; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number }
  | { readonly t: 'polyline'; readonly points: string }

const ICON_SHAPES: Record<MemoryIconName, readonly SvgPrimitive[]> = {
  'brain-circuit': [
    { t: 'path', d: 'M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z' },
    { t: 'path', d: 'M9 13a4.5 4.5 0 0 0 3-4' },
    { t: 'path', d: 'M12 13h4' },
    { t: 'path', d: 'M12 18h6a2 2 0 0 1 2 2v1' },
    { t: 'path', d: 'M12 8h8' },
    { t: 'path', d: 'M16 8V5a2 2 0 0 1 2-2' },
    { t: 'circle', cx: 16, cy: 13, r: 0.7 },
    { t: 'circle', cx: 18, cy: 3, r: 0.7 },
    { t: 'circle', cx: 20, cy: 21, r: 0.7 },
    { t: 'circle', cx: 20, cy: 8, r: 0.7 },
  ],
  search: [
    { t: 'circle', cx: 11, cy: 11, r: 8 },
    { t: 'path', d: 'm21 21-4.3-4.3' },
  ],
  layers: [
    { t: 'path', d: 'M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z' },
    { t: 'path', d: 'M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12' },
    { t: 'path', d: 'M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17' },
  ],
  pin: [
    { t: 'path', d: 'M12 17v5' },
    { t: 'path', d: 'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z' },
  ],
  inbox: [
    { t: 'polyline', points: '22 12 16 12 14 15 10 15 8 12 2 12' },
    { t: 'path', d: 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z' },
  ],
  folder: [
    { t: 'path', d: 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z' },
  ],
  settings: [
    { t: 'path', d: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z' },
    { t: 'circle', cx: 12, cy: 12, r: 3 },
  ],
  'panel-left-close': [
    { t: 'rect', x: 3, y: 3, width: 18, height: 18, rx: 2 },
    { t: 'path', d: 'M9 3v18' },
    { t: 'path', d: 'm16 15-3-3 3-3' },
  ],
  'panel-left-open': [
    { t: 'rect', x: 3, y: 3, width: 18, height: 18, rx: 2 },
    { t: 'path', d: 'M9 3v18' },
    { t: 'path', d: 'm14 9 3 3-3 3' },
  ],
  'panel-right': [
    { t: 'rect', x: 3, y: 3, width: 18, height: 18, rx: 2 },
    { t: 'path', d: 'M15 3v18' },
  ],
  'book-open': [
    { t: 'path', d: 'M12 7v14' },
    { t: 'path', d: 'M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z' },
  ],
  'sliders-horizontal': [
    { t: 'line', x1: 21, y1: 4, x2: 14, y2: 4 },
    { t: 'line', x1: 10, y1: 4, x2: 3, y2: 4 },
    { t: 'line', x1: 21, y1: 12, x2: 12, y2: 12 },
    { t: 'line', x1: 8, y1: 12, x2: 3, y2: 12 },
    { t: 'line', x1: 21, y1: 20, x2: 16, y2: 20 },
    { t: 'line', x1: 12, y1: 20, x2: 3, y2: 20 },
    { t: 'line', x1: 14, y1: 2, x2: 14, y2: 6 },
    { t: 'line', x1: 8, y1: 10, x2: 8, y2: 14 },
    { t: 'line', x1: 16, y1: 18, x2: 16, y2: 22 },
  ],
  clock: [
    { t: 'circle', cx: 12, cy: 12, r: 10 },
    { t: 'polyline', points: '12 6 12 12 16 14' },
  ],
  workflow: [
    { t: 'rect', x: 3, y: 3, width: 8, height: 8, rx: 2 },
    { t: 'path', d: 'M7 11v4a2 2 0 0 0 2 2h4' },
    { t: 'rect', x: 13, y: 13, width: 8, height: 8, rx: 2 },
  ],
  user: [
    { t: 'path', d: 'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2' },
    { t: 'circle', cx: 12, cy: 7, r: 4 },
  ],
  'folder-kanban': [
    { t: 'path', d: 'M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z' },
    { t: 'path', d: 'M8 10v4' },
    { t: 'path', d: 'M12 10v2' },
    { t: 'path', d: 'M16 10v6' },
  ],
  bot: [
    { t: 'path', d: 'M12 8V4H8' },
    { t: 'rect', x: 4, y: 8, width: 16, height: 12, rx: 2 },
    { t: 'path', d: 'M2 14h2' },
    { t: 'path', d: 'M20 14h2' },
    { t: 'path', d: 'M15 13v2' },
    { t: 'path', d: 'M9 13v2' },
  ],
  doc: [
    { t: 'path', d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' },
    { t: 'path', d: 'M14 2v4a2 2 0 0 0 2 2h4' },
    { t: 'path', d: 'M10 9H8' },
    { t: 'path', d: 'M16 13H8' },
    { t: 'path', d: 'M16 17H8' },
  ],
  network: [
    { t: 'rect', x: 16, y: 16, width: 6, height: 6, rx: 1 },
    { t: 'rect', x: 2, y: 16, width: 6, height: 6, rx: 1 },
    { t: 'rect', x: 9, y: 2, width: 6, height: 6, rx: 1 },
    { t: 'path', d: 'M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3' },
    { t: 'path', d: 'M12 12V8' },
  ],
  list: [
    { t: 'path', d: 'M3 12h.01' },
    { t: 'path', d: 'M3 18h.01' },
    { t: 'path', d: 'M3 6h.01' },
    { t: 'path', d: 'M8 12h13' },
    { t: 'path', d: 'M8 18h13' },
    { t: 'path', d: 'M8 6h13' },
  ],
  crosshair: [
    { t: 'circle', cx: 12, cy: 12, r: 10 },
    { t: 'line', x1: 22, y1: 12, x2: 18, y2: 12 },
    { t: 'line', x1: 6, y1: 12, x2: 2, y2: 12 },
    { t: 'line', x1: 12, y1: 6, x2: 12, y2: 2 },
    { t: 'line', x1: 12, y1: 22, x2: 12, y2: 18 },
  ],
  'git-branch': [
    { t: 'line', x1: 6, y1: 3, x2: 6, y2: 15 },
    { t: 'circle', cx: 18, cy: 6, r: 3 },
    { t: 'circle', cx: 6, cy: 18, r: 3 },
    { t: 'path', d: 'M18 9a9 9 0 0 1-9 9' },
  ],
  filter: [
    { t: 'path', d: 'M22 3H2l8 9.46V19l4 2v-8.54z' },
  ],
  archive: [
    { t: 'rect', x: 2, y: 3, width: 20, height: 5, rx: 1 },
    { t: 'path', d: 'M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8' },
    { t: 'path', d: 'M10 12h4' },
  ],
  history: [
    { t: 'path', d: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8' },
    { t: 'path', d: 'M3 3v5h5' },
    { t: 'path', d: 'M12 7v5l4 2' },
  ],
  'link-2': [
    { t: 'path', d: 'M9 17H7A5 5 0 0 1 7 7h2' },
    { t: 'path', d: 'M15 7h2a5 5 0 1 1 0 10h-2' },
    { t: 'line', x1: 8, y1: 12, x2: 16, y2: 12 },
  ],
  'more-horizontal': [
    { t: 'circle', cx: 12, cy: 12, r: 1 },
    { t: 'circle', cx: 19, cy: 12, r: 1 },
    { t: 'circle', cx: 5, cy: 12, r: 1 },
  ],
  plus: [
    { t: 'path', d: 'M5 12h14' },
    { t: 'path', d: 'M12 5v14' },
  ],
  minus: [
    { t: 'path', d: 'M5 12h14' },
  ],
  'maximize-2': [
    { t: 'polyline', points: '15 3 21 3 21 9' },
    { t: 'polyline', points: '9 21 3 21 3 15' },
    { t: 'line', x1: 21, y1: 3, x2: 14, y2: 10 },
    { t: 'line', x1: 3, y1: 21, x2: 10, y2: 14 },
  ],
  'minimize-2': [
    { t: 'polyline', points: '4 14 10 14 10 20' },
    { t: 'polyline', points: '20 10 14 10 14 4' },
    { t: 'line', x1: 14, y1: 10, x2: 21, y2: 3 },
    { t: 'line', x1: 3, y1: 21, x2: 10, y2: 14 },
  ],
  scan: [
    { t: 'path', d: 'M3 7V5a2 2 0 0 1 2-2h2' },
    { t: 'path', d: 'M17 3h2a2 2 0 0 1 2 2v2' },
    { t: 'path', d: 'M21 17v2a2 2 0 0 1-2 2h-2' },
    { t: 'path', d: 'M7 21H5a2 2 0 0 1-2-2v-2' },
  ],
  'trash-2': [
    { t: 'path', d: 'M3 6h18' },
    { t: 'path', d: 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6' },
    { t: 'path', d: 'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2' },
    { t: 'line', x1: 10, y1: 11, x2: 10, y2: 17 },
    { t: 'line', x1: 14, y1: 11, x2: 14, y2: 17 },
  ],
  pencil: [
    { t: 'path', d: 'M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z' },
    { t: 'path', d: 'm15 5 4 4' },
  ],
  'git-merge': [
    { t: 'circle', cx: 18, cy: 18, r: 3 },
    { t: 'circle', cx: 6, cy: 6, r: 3 },
    { t: 'path', d: 'M6 21V9a9 9 0 0 0 9 9' },
  ],
  download: [
    { t: 'path', d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' },
    { t: 'polyline', points: '7 10 12 15 17 10' },
    { t: 'line', x1: 12, y1: 15, x2: 12, y2: 3 },
  ],
  'refresh-cw': [
    { t: 'path', d: 'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8' },
    { t: 'path', d: 'M21 3v5h-5' },
    { t: 'path', d: 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16' },
    { t: 'path', d: 'M8 16H3v5' },
  ],
  check: [
    { t: 'path', d: 'M20 6 9 17l-5-5' },
  ],
  'chevron-right': [
    { t: 'path', d: 'm9 18 6-6-6-6' },
  ],
  'chevron-down': [
    { t: 'path', d: 'm6 9 6 6 6-6' },
  ],
  x: [
    { t: 'path', d: 'M18 6 6 18' },
    { t: 'path', d: 'm6 6 12 12' },
  ],
  'arrow-left': [
    { t: 'path', d: 'm12 19-7-7 7-7' },
    { t: 'path', d: 'M19 12H5' },
  ],
  pause: [
    { t: 'rect', x: 14, y: 4, width: 4, height: 16, rx: 1 },
    { t: 'rect', x: 6, y: 4, width: 4, height: 16, rx: 1 },
  ],
  play: [
    { t: 'path', d: 'm6 3 14 9-14 9V3z' },
  ],
  'rotate-ccw': [
    { t: 'path', d: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8' },
    { t: 'path', d: 'M3 3v5h5' },
  ],
  sparkles: [
    { t: 'path', d: 'M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z' },
  ],
  'arrow-up-down': [
    { t: 'path', d: 'm21 16-4 4-4-4' },
    { t: 'path', d: 'M17 20V4' },
    { t: 'path', d: 'm3 8 4-4 4 4' },
    { t: 'path', d: 'M7 4v16' },
  ],
  expand: [
    { t: 'path', d: 'm21 21-6-6m6 6v-4.8m0 4.8h-4.8' },
    { t: 'path', d: 'M3 16.2V21m0 0h4.8M3 21l6-6' },
    { t: 'path', d: 'M21 7.8V3m0 0h-4.8M21 3l-6 6' },
    { t: 'path', d: 'M3 7.8V3m0 0h4.8M3 3l6 6' },
  ],
  'shield-check': [
    { t: 'path', d: 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z' },
    { t: 'path', d: 'm9 12 2 2 4-4' },
  ],
  globe: [
    { t: 'circle', cx: 12, cy: 12, r: 10 },
    { t: 'path', d: 'M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20' },
    { t: 'path', d: 'M2 12h20' },
  ],
  code: [
    { t: 'polyline', points: '16 18 22 12 16 6' },
    { t: 'polyline', points: '8 6 2 12 8 18' },
  ],
  database: [
    { t: 'path', d: 'M3 5a9 3 0 1 0 18 0A9 3 0 1 0 3 5' },
    { t: 'path', d: 'M3 5v14a9 3 0 0 0 18 0V5' },
    { t: 'path', d: 'M3 12a9 3 0 0 0 18 0' },
  ],
  'check-square': [
    { t: 'path', d: 'M21 10.656V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12.344' },
    { t: 'path', d: 'm9 11 3 3L22 4' },
  ],
  'message-square': [
    { t: 'path', d: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z' },
  ],
  target: [
    { t: 'circle', cx: 12, cy: 12, r: 10 },
    { t: 'circle', cx: 12, cy: 12, r: 6 },
    { t: 'circle', cx: 12, cy: 12, r: 2 },
  ],
}

/** Props for {@link MemoryIcon}. */
export interface MemoryIconProps {
  readonly name: MemoryIconName
  readonly size?: number | undefined
  readonly strokeWidth?: number | undefined
  readonly className?: string | undefined
  readonly style?: CSSProperties | undefined
}

/**
 * Render one 24x24 Lucide stroke icon as inline SVG.
 * @param props - icon name, size, stroke width, and optional styling.
 * @returns inline SVG element.
 */
export function MemoryIcon({ name, size = 16, strokeWidth = 1.75, className, style }: MemoryIconProps): ReactElement {
  const shapes = ICON_SHAPES[name]
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      style={style}
    >
      {shapes.map((shape, idx) => {
        if (shape.t === 'path') return <path key={idx} d={shape.d} />
        if (shape.t === 'circle') return <circle key={idx} cx={shape.cx} cy={shape.cy} r={shape.r} />
        if (shape.t === 'rect') return <rect key={idx} x={shape.x} y={shape.y} width={shape.width} height={shape.height} rx={shape.rx} />
        if (shape.t === 'line') return <line key={idx} x1={shape.x1} y1={shape.y1} x2={shape.x2} y2={shape.y2} />
        return <polyline key={idx} points={shape.points} />
      })}
    </svg>
  )
}

/**
 * Map a memory record kind or entity type to its canonical Lucide icon name.
 * @param kind - memory kind or entity type identifier.
 * @returns matching icon name.
 */
export function iconForObjectKind(kind: string): MemoryIconName {
  switch (kind.toLowerCase()) {
    case 'fact':
    case 'knowledge':
    case 'concept':
      return 'book-open'
    case 'preference':
      return 'sliders-horizontal'
    case 'episode':
      return 'clock'
    case 'procedure':
      return 'workflow'
    case 'person':
      return 'user'
    case 'project':
      return 'folder-kanban'
    case 'agent':
      return 'bot'
    case 'technology':
    case 'system':
      return 'code'
    case 'document':
    case 'page':
      return 'doc'
    case 'task':
      return 'check-square'
    case 'goal':
      return 'target'
    case 'session':
    case 'comms':
      return 'message-square'
    case 'manual':
      return 'pencil'
    default:
      return 'book-open'
  }
}

/**
 * Map a structured object reference kind (`task`, `page`, `project`, `comms`, `goal`, `session`, `manual`)
 * to its canonical Lucide citation icon.
 * @param kind - object reference kind.
 * @returns matching citation icon name.
 */
export function iconForReferenceKind(kind: string): MemoryIconName {
  switch (kind.toLowerCase()) {
    case 'task':
      return 'check-square'
    case 'page':
    case 'document':
      return 'doc'
    case 'project':
      return 'folder-kanban'
    case 'comms':
    case 'session':
      return 'message-square'
    case 'goal':
      return 'target'
    case 'agent':
      return 'bot'
    case 'person':
      return 'user'
    case 'manual':
      return 'pencil'
    default:
      return 'link-2'
  }
}

const canvasPathCache = new Map<MemoryIconName, Path2D>()

function buildPath2D(name: MemoryIconName): Path2D {
  const path = new Path2D()
  const shapes = ICON_SHAPES[name]
  for (const s of shapes) {
    if (s.t === 'path') {
      path.addPath(new Path2D(s.d))
    } else if (s.t === 'circle') {
      const sub = new Path2D()
      sub.arc(s.cx, s.cy, s.r, 0, Math.PI * 2)
      path.addPath(sub)
    } else if (s.t === 'rect') {
      const sub = new Path2D()
      const rx = s.rx ?? 0
      if (rx > 0 && typeof sub.roundRect === 'function') {
        sub.roundRect(s.x, s.y, s.width, s.height, rx)
      } else {
        sub.rect(s.x, s.y, s.width, s.height)
      }
      path.addPath(sub)
    } else if (s.t === 'line') {
      const sub = new Path2D()
      sub.moveTo(s.x1, s.y1)
      sub.lineTo(s.x2, s.y2)
      path.addPath(sub)
    } else {
      const nums = s.points.trim().split(/[\s,]+/).map(Number)
      if (nums.length >= 4) {
        const sub = new Path2D()
        sub.moveTo(nums[0] ?? 0, nums[1] ?? 0)
        for (let i = 2; i + 1 < nums.length; i += 2) {
          sub.lineTo(nums[i] ?? 0, nums[i + 1] ?? 0)
        }
        path.addPath(sub)
      }
    }
  }
  return path
}

/**
 * Draw one cached Lucide vector icon centered at `(cx, cy)` on a Canvas 2D context.
 * @param ctx - target 2D canvas context.
 * @param name - icon identifier.
 * @param cx - center x in CSS pixels.
 * @param cy - center y in CSS pixels.
 * @param size - icon bounding box side in CSS pixels.
 * @param color - stroke color.
 * @param strokeWidth - stroke width in 24px icon space.
 */
export function drawNodeIconOnCanvas(
  ctx: CanvasRenderingContext2D,
  name: MemoryIconName,
  cx: number,
  cy: number,
  size: number,
  color: string,
  strokeWidth = 1.9,
): void {
  if (typeof Path2D === 'undefined') return
  let cached = canvasPathCache.get(name)
  if (cached === undefined) {
    cached = buildPath2D(name)
    canvasPathCache.set(name, cached)
  }
  const scale = size / 24
  ctx.save()
  ctx.translate(cx - size * 0.5, cy - size * 0.5)
  ctx.scale(scale, scale)
  ctx.strokeStyle = color
  ctx.lineWidth = strokeWidth
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.stroke(cached)
  ctx.restore()
}
