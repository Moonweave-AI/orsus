/** Full skill detail page: 48×48 squircle header, contextual "Try asking" prompts, SKILL.md viewer, and metadata sidebar. */
import { useState, type ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'
import {
  IconChevronLeftOutlineRegular, IconEditOutlineRegular, IconSparkleRegular, IconTrashOutlineRegular, lab,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { CustomizeModel } from './controller.ts'
import type { CustomizeT } from './locales.ts'
import { humanizePluginName, PromptCards } from './PluginPage.tsx'
import { SquircleGlyph } from './SquircleGlyph.tsx'
import type { SkillEntity } from './types.ts'
import css from './Customize.module.css'

const { Avatar, Badge, Button, EmptyState, PageFrame, Switch } = lab

const scopeLabel = (t: CustomizeT, scope: SkillEntity['scope']): string =>
  scope === 'space' ? t('space') : scope === 'personal' ? t('personal') : t('fromPlugin')

/** Props of {@link SkillDetailPage}. */
export interface SkillDetailPageProps {
  readonly t: CustomizeT
  readonly model: CustomizeModel
  /** The skill being viewed, or undefined if removed. */
  readonly skill: SkillEntity | undefined
  /** Back button label pointing to the Customize hub. */
  readonly backLabel: string
  readonly onBack: () => void
  readonly onToggle: (id: string, on: boolean) => void
  readonly onEdit: (skill: SkillEntity) => void
  readonly onDelete: (skill: SkillEntity) => void
}

/**
 * Full detail page for one workspace, personal, or plugin-provided skill.
 * @param props - skill entity, workspace model, and mutation handlers.
 * @returns skill detail page layout.
 */
export function SkillDetailPage({
  t, model, skill, backLabel, onBack, onToggle, onEdit, onDelete,
}: SkillDetailPageProps): ReactNode {
  const [copiedBody, setCopiedBody] = useState(false)
  const back = <Button v="ghost" size="sm" icon={IconChevronLeftOutlineRegular} onClick={onBack}>{backLabel}</Button>
  if (skill === undefined) {
    return (
      <div className={css.main}>
        <PageFrame width="wide" className={css.in} style={{ boxSizing: 'border-box' }}>
          {back}
          <EmptyState icon={IconSparkleRegular} title={t('noSkillsYet')} desc={t('itMayHaveBeenRemoved')} />
        </PageFrame>
      </div>
    )
  }
  const zh = t('locale.code') === 'zh'
  const displayName = zh ? (skill.name[0] || skill.name[1]) : (skill.name[1] || skill.name[0])
  const displayDesc = zh ? (skill.desc[0] || skill.desc[1]) : (skill.desc[1] || skill.desc[0])
  const readonly = skill.scope === 'plugin'
  const fromLabel = skill.from === undefined || skill.from === '' ? undefined : humanizePluginName(skill.from)
  const author = model.agents.find(item => item.id === skill.by)
  const holders = skill.agents.map(id => ({ id, name: model.agents.find(agent => agent.id === id)?.name ?? id }))
  const prompts: readonly [string, string, string] = [
    t('prompt.skill.1', { name: displayName }),
    t('prompt.skill.2', { name: displayName }),
    t('prompt.skill.3', { name: displayName }),
  ]
  const copyBody = (): void => {
    const clip = typeof navigator !== 'undefined' ? (navigator as { readonly clipboard?: Clipboard }).clipboard : undefined
    if (clip !== undefined) {
      void clip.writeText(skill.body).then(() => { setCopiedBody(true) }, () => { setCopiedBody(true) })
    } else {
      setCopiedBody(true)
    }
  }
  return (
    <div className={css.main} role="region" aria-label={displayName}>
      <PageFrame width="wide" className={css.in} style={{ boxSizing: 'border-box' }}>
        {back}
        <div className={css.dh}>
          <SquircleGlyph icon={IconSparkleRegular} tone="skill" size="lg" />
          <div className={css.grow}>
            <h1 className={`${css.dTitle} ${css.mono}`}>{displayName}</h1>
            <div className={css.badges}>
              <Badge v="outline">{scopeLabel(t, skill.scope)}</Badge>
              {skill.draft === true && <Badge v="warning">{t('draftAwaitingYourReview')}</Badge>}
              {author !== undefined && (
                <span className={css.actor}>
                  <Avatar kind="agent" name={author.name} size={14} />
                  {t('createdByName', { name: author.name })}
                </span>
              )}
            </div>
          </div>
          <div className={css.dact}>
            <span className={css.dswitch}>
              <Switch label={t('enable', { name: displayName })} checked={skill.on} onChange={(on) => { onToggle(skill.id, on) }} />
              <span>{skill.on ? t('enabled') : t('disabled')}</span>
            </span>
            <Button size="sm" icon={IconEditOutlineRegular} onClick={() => { onEdit(skill) }} disabled={readonly}>{t('edit')}</Button>
            {!readonly && (
              <Button size="sm" v="danger" icon={IconTrashOutlineRegular} onClick={() => { onDelete(skill) }}>{t('delete')}</Button>
            )}
          </div>
        </div>
        <div className={css.dgrid}>
          <div className={css.dmain}>
            {displayDesc !== '' && <p className={css.dlong}>{displayDesc}</p>}
            {readonly && <p className={css.caption}>{t('providedByThePluginAnd', { from: fromLabel ?? '' })}</p>}
            <PromptCards t={t} prompts={prompts} />
            <section aria-label={t('skillFileLabel')}>
              <div className={css.sectionHead}>
                <span className={css.sectionLabel}>{t('skillFileLabel')}</span>
                <Button size="xs" v="ghost" icon={copiedBody ? Check : Copy} onClick={copyBody}>
                  {t(copiedBody ? 'copied' : 'copy')}
                </Button>
              </div>
              <pre className={css.pre}>{skill.body}</pre>
            </section>
          </div>
          <aside className={css.dside} aria-label={t('details')}>
            <div className={css.metaCard}>
              <div className={css.props}>
                <div className={css.k}>{t('status')}</div>
                <div className={css.v}><Badge v={skill.on ? 'success' : 'outline'}>{skill.on ? t('enabled') : t('disabled')}</Badge></div>
                <div className={css.k}>{t('scope')}</div>
                <div className={css.v}><Badge v="outline">{scopeLabel(t, skill.scope)}</Badge></div>
                {fromLabel !== undefined && (
                  <>
                    <div className={css.k}>{t('source')}</div>
                    <div className={css.v}>{fromLabel}</div>
                  </>
                )}
                <div className={css.k}>{t('usedBy')}</div>
                <div className={css.v}>
                  {holders.length === 0 ? t('noAgentUsesItYet') : (
                    <span className={css.metaAgents}>
                      <span className={css.avstack}>
                        {holders.map(agent => <Avatar key={agent.id} kind="agent" name={agent.name} size={20} />)}
                      </span>
                      <span>{holders.map(agent => agent.name).join(t('list.sep'))}</span>
                    </span>
                  )}
                </div>
              </div>
            </div>
          </aside>
        </div>
      </PageFrame>
    </div>
  )
}
