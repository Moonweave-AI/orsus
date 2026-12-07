/**
 * Shared folder-git icon for conversation header and empty-hero workspace badges.
 *
 * @module @moonweaveai/cantilune-client-ui-conversation/src/client/skeleton/FolderGitIcon.tsx
 */

import type { CSSProperties } from 'react'

/**
 * Render the folder-git glyph at the requested square pixel size.
 * @param props - Icon dimensions and optional styling attributes.
 * @returns The SVG icon element.
 */
export function FolderGitIcon({
  size = 14,
  className,
  style,
}: {
  size?: number | undefined
  className?: string | undefined
  style?: CSSProperties | undefined
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      style={style}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="13" r="2" />
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
      <path d="M14 13h3" />
      <path d="M7 13h3" />
    </svg>
  )
}
