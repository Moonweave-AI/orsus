/** The Skills tab: the Space's skills, the member's own, and those that plugins bring, each with its switch. */

import type { ReactNode } from 'react'
import { FileText } from 'lucide-react'
import { Button, EmptyState, Tag } from '@moonweaveai/orsus-client-ui-primitives'
import type { CustomizeT } from './locales.ts'
import type { SkillEntity } from './types.ts'
import { DirectoryRow, RowList, Section, useViewOnly } from './directory/parts.tsx'
import css from './directory/directory.module.css'

/** Props of {@link SkillsTab}. */
export interface SkillsTabProps {
  readonly t: CustomizeT
  /** Skills after search and filters. */
  readonly skills: readonly SkillEntity[]
  /** Whether the workspace has any skill. */
  readonly any: boolean
  readonly query: string
  readonly onOpen: (id: string) => void
  readonly onToggle: (id: string, on: boolean) => void
  readonly onCreate: () => void
  readonly onClear: () => void
}

/**
 * Render the skills in their three groups.
 * @param props - skills and actions.
 * @returns the tab body.
 */
export function SkillsTab({ t, skills, any, query, onOpen, onToggle, onCreate, onClear }: SkillsTabProps): ReactNode {
  const viewOnly = useViewOnly()
  const zh = t('locale.code') === 'zh'
  if (!any) {
    return (
      <EmptyState
        illustration="skills"
        title={t('noSkillsYet')}
        body={t('aSkillIsAWritten')}
        action={viewOnly === undefined ? <Button variant="primary" onClick={onCreate}>{t('newSkill')}</Button> : undefined}
      />
    )
  }
  if (skills.length === 0) {
    return (
      <EmptyState
        illustration="search-none"
        title={t('noSkillsMatch', { q: query })}
        body={t('noMatchBody')}
        action={<Button variant="primary" onClick={onClear}>{t('clearFilters')}</Button>}
        secondary={viewOnly === undefined ? <Button variant="ghost" onClick={onCreate}>{t('newSkill')}</Button> : undefined}
      />
    )
  }
  const groups = [
    ['space', t('space')],
    ['personal', t('personal')],
    ['plugin', t('dir.fromPlugins')],
  ] as const
  return (
    <RowList>
      {groups.map(([scope, title]) => {
        const members = skills.filter(skill => skill.scope === scope)
        if (members.length === 0) return null
        return (
          <Section key={scope} title={title} count={members.length}>
            {members.map((skill) => {
              const name = zh ? (skill.name[0] || skill.name[1]) : (skill.name[1] || skill.name[0])
              return (
                <DirectoryRow
                  key={skill.id}
                  name={name}
                  summary={zh ? (skill.desc[0] || skill.desc[1]) : (skill.desc[1] || skill.desc[0])}
                  glyph={<span className={css.glyph} aria-hidden="true"><FileText size={20} /></span>}
                  dim={!skill.on}
                  tags={skill.draft === true ? <Tag tone="warning">{t('draft')}</Tag> : undefined}
                  onOpen={() => { onOpen(skill.id) }}
                  end={(
                    <button
                      type="button"
                      role="switch"
                      aria-checked={skill.on}
                      aria-label={t('enable', { name })}
                      className={css.check}
                      disabled={viewOnly !== undefined}
                      title={viewOnly}
                      onClick={() => { onToggle(skill.id, !skill.on) }}
                    />
                  )}
                />
              )
            })}
          </Section>
        )
      })}
    </RowList>
  )
}
