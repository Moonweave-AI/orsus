/** Full skill detail page: 48×48 squircle header, contextual "Try asking" prompts, SKILL.md viewer, and metadata sidebar. */
import { useContext, useState, type ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'
import {
  IconEditOutlineRegular, IconSparkleRegular, IconTrashOutlineRegular, kit, Button, EmptyState,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { CustomizeModel } from './controller.ts'
import { DetailBackRow } from './DetailBackRow.tsx'
import { DetailMetaAside } from './DetailMetaAside.tsx'
import type { CustomizeT } from './locales.ts'
import { categoryLabelKey, humanizePluginName, PromptCards } from './PluginPage.tsx'
import { SquircleGlyph } from './SquircleGlyph.tsx'
import type { SkillEntity } from './types.ts'
import css from './Customize.module.css'

import { ViewOnly } from './view-only.ts'

const { Badge, PageFrame, PersonAvatar, Switch } = kit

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
  const viewOnly = useContext(ViewOnly)
  const [copiedBody, setCopiedBody] = useState(false)
  const back = <DetailBackRow label={backLabel} onBack={onBack} />
  if (skill === undefined) {
    return (
      <div className={css.main}>
        <PageFrame width="wide" className={css.in} style={{ boxSizing: 'border-box' }}>
          {back}
          <EmptyState illustration="missing" title={t('skillNotFound')} body={t('itMayHaveBeenRemoved')} />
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
  const holders = skill.agents.map((id) => {
    const matched = model.agents.find(agent => agent.id === id)
    return { id, name: matched?.name ?? id, ...(matched?.avatar === undefined ? {} : { avatar: matched.avatar }) }
  })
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
            <h1 className={css.dTitle}>{displayName}</h1>
            <div className={css.badges}>
              <Badge>{scopeLabel(t, skill.scope)}</Badge>
              {skill.draft === true && <Badge dot="warning">{t('draftAwaitingYourReview')}</Badge>}
              {author !== undefined && (
                <span className={css.actor}>
                  <PersonAvatar id={author.id} kind="agent" name={author.name} avatar={author.avatar} size={14} />
                  {t('createdByName', { name: author.name })}
                </span>
              )}
            </div>
          </div>
          <div className={css.dact}>
            <span className={css.dswitch}>
              <Switch label={t('enable', { name: displayName })} checked={skill.on} onChange={(on) => { onToggle(skill.id, on) }} disabled={viewOnly !== undefined} />
              <span>{skill.on ? t('enabled') : t('disabled')}</span>
            </span>
            <Button variant="secondary" size="sm" icon={<IconEditOutlineRegular size={16} />} onClick={() => { onEdit(skill) }} disabled={readonly || viewOnly !== undefined} title={viewOnly}>{t('edit')}</Button>
            {!readonly && (
              <Button size="sm" variant="danger" icon={<IconTrashOutlineRegular size={16} />} onClick={() => { onDelete(skill) }} disabled={viewOnly !== undefined} title={viewOnly}>{t('delete')}</Button>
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
                <Button size="xs" variant="ghost" icon={copiedBody ? <Check size={14} /> : <Copy size={14} />} onClick={copyBody}>
                  {t(copiedBody ? 'copied' : 'copy')}
                </Button>
              </div>
              <pre className={css.pre}>{skill.body}</pre>
            </section>
          </div>
          <DetailMetaAside t={t} agents={holders}>
            <div className={css.k}>{t('status')}</div>
            <div className={css.v}><Badge v={skill.on ? 'success' : 'outline'}>{skill.on ? t('enabled') : t('disabled')}</Badge></div>
            <div className={css.k}>{t('scope')}</div>
            <div className={css.v}><Badge>{scopeLabel(t, skill.scope)}</Badge></div>
            {categoryLabelKey(skill.category) !== undefined && (
              <>
                <div className={css.k}>{t('category')}</div>
                <div className={css.v}>{t(categoryLabelKey(skill.category) ?? 'cat.custom')}</div>
              </>
            )}
            {skill.version !== undefined && skill.version !== '' && (
              <>
                <div className={css.k}>{t('version')}</div>
                <div className={`${css.v} ${css.tnum}`}>{skill.version}</div>
              </>
            )}
            {fromLabel !== undefined && (
              <>
                <div className={css.k}>{t('source')}</div>
                <div className={css.v}>{fromLabel}</div>
              </>
            )}
            {skill.tags !== undefined && skill.tags.length > 0 && (
              <>
                <div className={css.k}>{t('tagsLabel')}</div>
                <div className={css.v}>{skill.tags.map(tag => <Badge key={tag} v="outline">{tag}</Badge>)}</div>
              </>
            )}
          </DetailMetaAside>
        </div>
      </PageFrame>
    </div>
  )
}
