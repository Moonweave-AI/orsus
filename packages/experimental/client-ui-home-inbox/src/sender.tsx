/** The picture of whoever sent a waiting item. */
import type { ReactElement } from 'react'
import { IconTile, conceptIcons, kit } from '@moonweaveai/orsus-client-ui-primitives'

/** Sender id of the alerts an automation run writes; it names no member. */
export const AUTOMATION_SENDER = 'automations'

/**
 * Render the portrait of a person or agent, or the automation symbol for an alert no member sent.
 * @param props - props of the portrait.
 * @returns the picture.
 */
export function SenderMark(props: Parameters<typeof kit.PersonAvatar>[0]): ReactElement {
  if (props.id !== AUTOMATION_SENDER) return <kit.PersonAvatar {...props} />
  const { size } = props
  // Inside a sentence there is no room for a tile.
  if (size !== undefined && size < 24) return <conceptIcons.automation size={16} />
  return <IconTile icon={<conceptIcons.automation size={16} />} hue="teal" size={size === 24 || size === 36 ? size : 28} />
}
