/**
 * Full skill detail page: squircle header, contextual prompts, rendered Markdown SKILL.md & companion file viewer,
 * per-agent switches, and metadata sidebar.
 */
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, Copy, FileText } from 'lucide-react'
import {
  ErrorBar, IconEditOutlineRegular, IconSparkleRegular, IconTrashOutlineRegular, MarkdownText, SegmentedControl,
  kit, Button, EmptyState, writeClipboard,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { CustomizeModel, Outcome } from './controller.ts'
import { DetailBackRow } from './DetailBackRow.tsx'
import { DetailMetaAside } from './DetailMetaAside.tsx'
import type { CustomizeT } from './locales.ts'
import { categoryLabelKey, humanizePluginName, PromptCards } from './PluginPage.tsx'
import { SquircleGlyph } from './SquircleGlyph.tsx'
import type { SkillEntity } from './types.ts'
import css from './Customize.module.css'
import dir from './directory/directory.module.css'
import { ViewOnly } from './view-only.ts'

const { AgentAvatar, Badge, PageFrame, PersonAvatar, Switch } = kit

const scopeLabel = (t: CustomizeT, scope: SkillEntity['scope']): string =>
  scope === 'space' ? t('space') : scope === 'personal' ? t('personal') : t('fromPlugin')

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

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
  readonly onAssignAgent?: ((id: string, agent: string, assign: boolean) => void) | undefined
  readonly onReadFile?: ((id: string, path: string) => Promise<Outcome>) | undefined
  readonly onEdit: (skill: SkillEntity) => void
  readonly onDelete: (skill: SkillEntity) => void
}

/**
 * Full detail page for one workspace, personal, or plugin-provided skill.
 * @param props - skill entity, workspace model, and mutation handlers.
 * @returns skill detail page layout.
 */
export function SkillDetailPage({
  t, model, skill, backLabel, onBack, onToggle, onAssignAgent, onReadFile, onEdit, onDelete,
}: SkillDetailPageProps): ReactNode {
  const viewOnly = useContext(ViewOnly)
  const [copyStatus, setCopyStatus] = useState<'copy' | 'copied' | 'copyFailed'>('copy')
  const [viewMode, setViewMode] = useState<'rendered' | 'source'>('rendered')
  const [activeFile, setActiveFile] = useState('SKILL.md')
  const [companionCache, setCompanionCache] = useState<Readonly<Record<string, string>>>({})
  const [loadingFile, setLoadingFile] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)
  const readSeq = useRef(0)

  useEffect(() => {
    readSeq.current += 1
    setActiveFile('SKILL.md')
    setCompanionCache({})
    setLoadingFile(false)
    setFileError(null)
    setViewMode('rendered')
    setCopyStatus('copy')
  }, [skill?.id])

  const markdownLabels = useMemo(() => ({
    code: { copyLabel: t('copy'), copiedLabel: t('copied') },
    footnotes: t('skill.footnotes'),
  }), [t])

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
  const files = skill.files !== undefined && skill.files.length > 0
    ? skill.files
    : [{ path: 'SKILL.md', size: skill.body.length }]

  const holders = skill.agents.map((id) => {
    const matched = model.agents.find(agent => agent.id === id)
    return { id, name: matched?.name ?? id, ...(matched?.avatar === undefined ? {} : { avatar: matched.avatar }) }
  })
  const prompts: readonly [string, string, string] = [
    t('prompt.skill.1', { name: displayName }),
    t('prompt.skill.2', { name: displayName }),
    t('prompt.skill.3', { name: displayName }),
  ]

  const selectFile = (filePath: string): void => {
    const seq = ++readSeq.current
    setActiveFile(filePath)
    setCopyStatus('copy')
    setFileError(null)
    if (filePath === 'SKILL.md' || companionCache[filePath] !== undefined || onReadFile === undefined) {
      setLoadingFile(false)
      return
    }
    setLoadingFile(true)
    void onReadFile(skill.id, filePath).then(
      (outcome) => {
        if (readSeq.current !== seq) return
        setLoadingFile(false)
        if (!outcome.ok) {
          setFileError(t(outcome.key))
          return
        }
        if (typeof outcome.value === 'string') {
          const text = outcome.value
          setCompanionCache(prev => ({ ...prev, [filePath]: text }))
        }
      },
      () => {
        if (readSeq.current !== seq) return
        setLoadingFile(false)
        setFileError(t('reason.generic'))
      },
    )
  }

  const activeText = activeFile === 'SKILL.md' ? skill.body : (companionCache[activeFile] ?? '')
  const isMarkdownFile = /\.mdx?$/iu.test(activeFile)

  const copyBody = (): void => {
    void writeClipboard(activeText).then((ok) => { setCopyStatus(ok ? 'copied' : 'copyFailed') })
  }

  return (
    <div className={css.main} data-page-scroll="" role="region" aria-label={displayName}>
      <PageFrame width="wide" className={css.in} style={{ boxSizing: 'border-box' }}>
        {back}
        <div className={css.dh}>
          <SquircleGlyph icon={IconSparkleRegular} tone="skill" size="lg" />
          <div className={css.grow}>
            <h1 className={css.dTitle}>{displayName}</h1>
            <div className={css.badges}>
              <Badge>{scopeLabel(t, skill.scope)}</Badge>
              {fromLabel !== undefined && <Badge v="outline">{fromLabel}</Badge>}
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
            {!readonly && (
              <>
                <Button variant="secondary" size="sm" icon={<IconEditOutlineRegular size={16} />} onClick={() => { onEdit(skill) }} disabled={viewOnly !== undefined} title={viewOnly}>{t('edit')}</Button>
                <Button size="sm" variant="danger" icon={<IconTrashOutlineRegular size={16} />} onClick={() => { onDelete(skill) }} disabled={viewOnly !== undefined} title={viewOnly}>{t('delete')}</Button>
              </>
            )}
          </div>
        </div>
        <div className={css.dgrid}>
          <div className={css.dmain}>
            {displayDesc !== '' && <p className={css.dlong}>{displayDesc}</p>}
            {readonly && fromLabel !== undefined && <p className={css.caption}>{t('providedByThePluginAnd', { from: fromLabel })}</p>}
            <PromptCards t={t} prompts={prompts} />

            {files.length > 0 && (
              <section aria-label={t('skill.files')}>
                <div className={css.sectionHead}>
                  <span className={css.sectionLabel}>{t('skill.files')}</span>
                  <span className={css.caption}>{files.length}</span>
                </div>
                <div className={dir.fileChips}>
                  {files.map(file => (
                    <button
                      key={file.path}
                      type="button"
                      className={dir.fileChip}
                      aria-pressed={activeFile === file.path}
                      onClick={() => { selectFile(file.path) }}
                    >
                      <FileText size={13} aria-hidden="true" />
                      <span>{file.path}</span>
                      {file.size > 0 && <span className={dir.fileSize}>{formatFileSize(file.size)}</span>}
                    </button>
                  ))}
                </div>
              </section>
            )}

            <section aria-label={activeFile}>
              <div className={css.sectionHead}>
                <span className={css.sectionLabel}>{activeFile}</span>
                <div className={dir.actions}>
                  {isMarkdownFile && activeText.trim() !== '' && (
                    <SegmentedControl
                      id="skill-view-mode"
                      label={activeFile}
                      value={viewMode}
                      onChange={(next) => { setViewMode(next) }}
                      options={[
                        { value: 'rendered', label: t('skill.rendered') },
                        { value: 'source', label: t('skill.source') },
                      ]}
                    />
                  )}
                  <Button size="xs" variant="ghost" icon={copyStatus === 'copied' ? <Check size={14} /> : <Copy size={14} />} disabled={activeText.trim() === ''} onClick={copyBody}>
                    {t(copyStatus)}
                  </Button>
                </div>
              </div>
              {fileError !== null && <ErrorBar onDismiss={() => { setFileError(null) }}>{fileError}</ErrorBar>}
              {loadingFile && activeText === '' ? (
                <p className={css.caption}>{t('loading')}</p>
              ) : activeText.trim() === '' ? (
                fileError === null ? <p className={css.caption}>{t(readonly ? 'skillBodyUnavailable' : 'skillBodyEmpty')}</p> : null
              ) : isMarkdownFile && viewMode === 'rendered' ? (
                <div className={dir.markdownBody}>
                  <MarkdownText text={activeText} labels={markdownLabels} />
                </div>
              ) : (
                <pre className={css.pre}>{activeText}</pre>
              )}
            </section>

            {model.agents.length > 0 && (
              <section aria-label={t('skill.agentAccess')}>
                <div className={css.sectionHead}>
                  <span className={css.sectionLabel}>{t('skill.agentAccess')}</span>
                </div>
                <div className={dir.agentList}>
                  {model.agents.map((agent) => {
                    const assigned = skill.agents.includes(agent.id)
                    return (
                      <div key={agent.id} className={dir.line}>
                        <AgentAvatar live={false} agentId={agent.id} name={agent.name} avatar={agent.avatar} size={24} presence={false} />
                        <div className={dir.lineText}>
                          <div className={dir.lineName}>{agent.name}</div>
                        </div>
                        <Switch
                          label={t('enable', { name: agent.name })}
                          checked={assigned}
                          disabled={viewOnly !== undefined || onAssignAgent === undefined}
                          onChange={(nextOn) => { onAssignAgent?.(skill.id, agent.id, nextOn) }}
                        />
                      </div>
                    )
                  })}
                </div>
              </section>
            )}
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
