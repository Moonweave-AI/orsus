/** PLACEHOLDER (foundation-app): icons the shell needs that `ds/icons.tsx` does not export yet. Move into ds/icons.tsx. */
import type { IconProps } from '../../ds/icons.tsx'

function draw(name: string, d: string) {
  const Icon = ({ size = 16, className }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true" data-icon={name}><path d={d} /></svg>
  )
  Icon.displayName = `Icon_${name}`
  return Icon
}
export const IconFolder = draw('folder', 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z')
export const IconMenu = draw('menu', 'M4 12h16M4 6h16M4 18h16')
export const IconUndo = draw('undo', 'M3 7v6h6M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13')
export const IconWifiOff = draw('wifi-off', 'M12 20h.01M8.5 16.43a5 5 0 0 1 7 0M5 12.86a10 10 0 0 1 5.17-2.7M2 8.82a15 15 0 0 1 4.17-2.65M10.66 5c4.01-.36 8.14.9 11.34 3.76M16.85 11.25a10 10 0 0 1 2.22 1.68M2 2l20 20')
export const IconKeyboard = draw('keyboard', 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM6 8h.01M10 8h.01M14 8h.01M18 8h.01M8 12h.01M12 12h.01M16 12h.01M7 16h10')
export const IconLayers = draw('layers', 'm12 2 10 5-10 5L2 7zM2 17l10 5 10-5M2 12l10 5 10-5')
export const IconExternal = draw('external', 'M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6')
export const IconPanelRight = draw('panel-right', 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM15 3v18')
export const IconFile = draw('file', 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7zM14 2v4a2 2 0 0 0 2 2h4M10 13h4M10 17h4')
