/** Icons of the shortcut controls and their feedback, colored by the owning UI. */
import { IconCheckCircleOutlineRegular, IconEditOutlineRegular, IconWarningOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'

const artwork = { edit: IconEditOutlineRegular, error: IconWarningOutlineRegular, success: IconCheckCircleOutlineRegular }

/**
 * Render a shortcut icon.
 * @param props - icon kind and semantic color class.
 * @returns an ornamental icon hidden from assistive technology.
 */
export function ShortcutIcon({ kind, className }: { kind: keyof typeof artwork; className?: string | undefined }) {
  const Icon = artwork[kind]
  return <Icon size={kind === 'edit' ? 12 : 16} {...(className === undefined ? {} : { className })} />
}
