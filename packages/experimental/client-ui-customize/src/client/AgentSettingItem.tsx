/** One Agent's row in a settings list: its portrait and name before the setting's control. */
import type { ReactNode } from 'react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { AutonomyRow } from './settings-controller.ts'
import css from './Settings.module.css'

const { PersonAvatar, SettingItem } = kit

/**
 * Render an Agent's settings row.
 * @param props.agent - the Agent the setting belongs to.
 * @param props.control - the setting's control, or its value when it cannot be changed.
 * @returns the settings row.
 */
export function AgentSettingItem({ agent, control }: { readonly agent: AutonomyRow; readonly control: ReactNode }): ReactNode {
  return (
    <SettingItem
      className={css.flatRow}
      lead={<PersonAvatar id={agent.id} kind="agent" name={agent.name} avatar={agent.avatar} size={24} />}
      label={agent.name}
      control={control}
    />
  )
}
