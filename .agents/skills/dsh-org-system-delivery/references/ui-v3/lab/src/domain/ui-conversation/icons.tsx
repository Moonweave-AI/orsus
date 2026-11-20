/** Glyphs used by the conversation surface that the shared set lacks (same 24 grid, 1.5px round outline). */
import type { ReactNode } from 'react'
import type { IconProps } from '../../ds/index.ts'

function draw(name: string, shapes: ReactNode) {
  const Icon = ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true" data-icon={name}>{shapes}</svg>
  )
  Icon.displayName = `Icon_${name}`
  return Icon
}
export const IconTerminal = draw('terminal', <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3M13 15h4" /></>)
export const IconDiff = draw('diff', <><path d="M12 5v8M8 9h8M8 18h8" /><rect x="4" y="3" width="16" height="18" rx="2" /></>)
export const IconWrench = draw('wrench', <path d="M14.7 6.3a4 4 0 0 0-5.4 5.2L3.5 17.3a1.6 1.6 0 0 0 2.3 2.3l5.8-5.8a4 4 0 0 0 5.2-5.4l-2.4 2.4-2-.5-.5-2z" />)
export const IconFileText = draw('file-text', <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h6" /></>)
export const IconChecklist = draw('checklist', <><path d="m4 6 1.5 1.5L8 5M4 12l1.5 1.5L8 11M4 18l1.5 1.5L8 17M12 6h8M12 12h8M12 18h8" /></>)
export const IconBranch = draw('branch', <><circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="9" r="2" /><path d="M6 7v10M18 11c0 4-6 3-12 6" /></>)
export const IconMaximize = draw('maximize', <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />)
export const IconMinimize = draw('minimize', <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />)
export const IconAt = draw('at', <><circle cx="12" cy="12" r="4" /><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" /></>)
export const IconSlash = draw('slash', <path d="M16 4 8 20" />)
export const IconStop = draw('stop', <rect x="6" y="6" width="12" height="12" rx="2" />)
export const IconThumbUp = draw('thumb-up', <path d="M7 11v9H4v-9zM7 11l4-7a2 2 0 0 1 2 2v4h6a2 2 0 0 1 2 2l-1 6a2 2 0 0 1-2 2H7" />)
export const IconThumbDown = draw('thumb-down', <path d="M17 13V4h3v9zM17 13l-4 7a2 2 0 0 1-2-2v-4H5a2 2 0 0 1-2-2l1-6a2 2 0 0 1 2-2h11" />)
export const IconImage = draw('image', <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="m21 16-5-5-8 9" /></>)
export const IconFolderOpen = draw('folder-open', <path d="M3 8a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H7l-3 8zM7 11h15l-3 8H4" />)
export const IconBack = draw('back', <path d="M19 12H5M11 6l-6 6 6 6" />)
export const IconForward = draw('forward', <path d="M5 12h14M13 6l6 6-6 6" />)
export const IconZoomIn = draw('zoom-in', <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4M11 8v6M8 11h6" /></>)
export const IconZoomOut = draw('zoom-out', <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4M8 11h6" /></>)
export const IconUndoArrow = draw('undo', <path d="M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3" />)
export const IconFile = draw('file', <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7zM14 2v4a2 2 0 0 0 2 2h4M10 13h4M10 17h4" />)
export const IconFolder = draw('folder', <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z" />)
export const IconPanelRight = draw('panel-right', <path d="M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM15 3v18" />)
