/** Space-specific outline icons (Lucide geometry, 1.5px stroke) used by the block editor and database views. Lands in ui-space next to its components. */
import type { ReactNode } from 'react'
import type { IconProps } from '../../ds/index.ts'

function draw(name: string, shapes: ReactNode) {
  const Icon = ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true" data-icon={name}>{shapes}</svg>
  )
  Icon.displayName = `Icon_${name}`
  return Icon
}
export const IconFolder = draw('folder', <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z" />)
export const IconFile = draw('file', <><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z" /><path d="M14 2v5h6M9 13h6M9 17h6" /></>)
export const IconComment = draw('comment', <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />)
export const IconTable = draw('table', <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18M3 15h18M9 4v16" /></>)
export const IconGrid = draw('grid', <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>)
export const IconCode = draw('code', <path d="m16 18 6-6-6-6M8 6l-6 6 6 6" />)
export const IconQuote = draw('quote', <path d="M4 6v12M9 8h11M9 12h11M9 16h7" />)
export const IconHeading = draw('heading', <path d="M6 4v16M18 4v16M6 12h12" />)
export const IconListOrdered = draw('list-ordered', <path d="M10 6h11M10 12h11M10 18h11M4 6h1v4M4 10h2M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" />)
export const IconCheckSquare = draw('check-square', <><path d="m9 11 3 3L22 4" /><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" /></>)
export const IconShare = draw('share', <><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4" /></>)
export const IconDatabase = draw('database', <><ellipse cx="12" cy="5" rx="9" ry="3" /><path d="M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5M3 12c0 1.7 4 3 9 3s9-1.3 9-3" /></>)
export const IconCallout = draw('callout', <><circle cx="12" cy="12" r="10" /><path d="M12 16v-4M12 8h.01" /></>)
export const IconText = draw('text', <path d="M4 7V5h16v2M9 19h6M12 5v14" />)
export const IconHash = draw('hash', <path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18" />)
export const IconTag = draw('tag', <><path d="M12 2H2v10l9.3 9.3a1 1 0 0 0 1.4 0l8.6-8.6a1 1 0 0 0 0-1.4z" /><path d="M7 7h.01" /></>)
export const IconSquareCheck = draw('square-check', <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="m9 12 2 2 4-4" /></>)
export const IconMinusLine = draw('divider', <path d="M3 12h18" />)
export const IconSync = draw('sync', <><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.5 6.2L3 16M3 21v-5h5" /></>)
export const IconUndoArrow = draw('undo', <path d="M3 7v6h6M3 13a9 9 0 1 0 3-7.7L3 8" />)
