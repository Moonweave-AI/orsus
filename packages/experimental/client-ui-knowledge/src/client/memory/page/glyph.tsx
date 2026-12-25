/** Memory icons at the page's regular stroke, plus the component form the shared kit controls take. */

import type { ReactElement } from 'react'
import { MemoryIcon, type MemoryIconProps } from '../design/icons.tsx'

/**
 * Render one icon at regular weight.
 * @param props - icon name and size.
 * @returns the icon.
 */
export function Glyph({ name, size = 16 }: Pick<MemoryIconProps, 'name' | 'size'>): ReactElement {
  return <MemoryIcon name={name} size={size} />
}

function asLabIcon(name: MemoryIconProps['name']) {
  return ({ size = 16 }: { readonly size?: number | undefined }): ReactElement => <Glyph name={name} size={size} />
}

/** Icon components for kit controls that render the glyph themselves. */
export const LabIcons = {
  settings: asLabIcon('settings-2'),
  compare: asLabIcon('git-compare'),
  sparkles: asLabIcon('sparkles-detailed'),
  list: asLabIcon('list'),
  graph: asLabIcon('network'),
  close: asLabIcon('x'),
}
