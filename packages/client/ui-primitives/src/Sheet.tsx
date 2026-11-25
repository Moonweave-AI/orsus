/** Side sheet with the shared modal focus, Escape, and return-focus behavior. */
import type { ComponentProps } from 'react'
import { Modal } from './Modal.tsx'

/** Render a detail or editing sheet from the trailing edge of the viewport.
 * @param props - localized heading, dismissal action, body and optional footer.
 * @returns the mounted sheet when open.
 */
export function Sheet(props: Omit<ComponentProps<typeof Modal>, 'headless' | 'placement' | 'closeLabel'> & { closeLabel: string }) {
  return <Modal {...props} placement="end" />
}
