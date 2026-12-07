/**
 * Shared right-hand metadata aside and agent-usage row for Plugin and Skill detail pages.
 *
 * @module @moonweaveai/orsus-experimental-client-ui-customize/src/client/DetailMetaAside.tsx
 */

import type { ReactNode } from 'react'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
import type { CustomizeT } from './locales.ts'
import css from './Customize.module.css'

const { PersonAvatar } = lab

/** Minimal agent descriptor displayed in the "Used by" metadata row. */
export interface UsedByAgent {
  readonly id: string
  readonly name: string
  readonly avatar?: string | undefined
}

/**
 * Render the metadata sidebar card for a Plugin or Skill detail page, including the trailing "Used by" row.
 * @param props - Translator, leading metadata rows, and list of agents using the item.
 * @returns The `<aside>` metadata panel.
 */
export function DetailMetaAside({
  t,
  agents,
  children,
}: {
  readonly t: CustomizeT
  readonly agents: readonly UsedByAgent[]
  readonly children: ReactNode
}): ReactNode {
  return (
    <aside className={css.dside} aria-label={t('details')}>
      <div className={css.metaCard}>
        <div className={css.props}>
          {children}
          <div className={css.k}>{t('usedBy')}</div>
          <div className={css.v}>
            {agents.length === 0 ? t('noAgentUsesItYet') : (
              <span className={css.metaAgents}>
                <span className={css.avstack}>
                  {agents.map(agent => <PersonAvatar key={agent.id} id={agent.id} kind="agent" name={agent.name} avatar={agent.avatar} size={20} />)}
                </span>
                <span>{agents.map(agent => agent.name).join(t('list.sep'))}</span>
              </span>
            )}
          </div>
        </div>
      </div>
    </aside>
  )
}
