/**
 * EmptyHero (D1): the new-session hero with brand mark, workspace picker, agent preset and the composer.
 * Slots `conversation.hero.*` in the product. Lands in `ui-conversation` (preset picker in `ui-agent-preset`,
 * workspace picker in `ui-workspace`).
 */
import type { ReactNode } from 'react'
import { CantiluneMark } from '@prim/CantiluneMark.tsx'
import { Button, IconChevronLeft, IconSparkle, Select, StatusChip } from '../../ds/index.ts'
import { IconFolder } from './icons.tsx'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { useStore } from '../../store/index.ts'
import { sessionStatus } from '../../screens/conversation/model.ts'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import '../../screens/conversation/i18nV5.ts'
import css from './conversation.module.css'

export const PRESETS = ['general', 'coder', 'researcher', 'writer', 'assembler'] as const

const IDEAS: { n: number }[] = [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }]

/** Creator entry (`ui-agent-preset`): the hero for a Creator-mode task, which has its own title, ideas and no workspace / preset pickers. */
export type CreatorKind = 'hire' | 'automation'

export function EmptyHero({ workspaceId, onWorkspace, preset, onPreset, onSuggestion, creator, children }: { workspaceId: string; onWorkspace: (id: string) => void; preset: string; onPreset: (p: string) => void; onSuggestion: (text: string) => void; creator?: CreatorKind; children: ReactNode }) {
  const t = useT(); const lang = useLang(); const f = useFormat()
  const workspaces = useStore((s) => s.c.workspaces.filter((w) => !w.deletedAt))
  const recent = useStore((s) => [...s.c.sessions].filter((x) => !x.deletedAt && !x.archivedAt).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 3))
  return (
    <div className={css.heroRoot}>
      <div className={css.heroCol}>
        {creator && (
          <div style={{ alignSelf: 'flex-start', marginBottom: 4 }}>
            <Button variant="ghost" size="sm" icon={<IconChevronLeft size={14} />} onClick={() => { navigate(creator === 'hire' ? ROUTES.workforce : ROUTES.automations) }}>
              {t('common.back')}
            </Button>
          </div>
        )}
        <div className={css.brand}>
          <span className={css.mark}><CantiluneMark size={36} /></span>
          <h1>{t(creator ? `conv.hero.${creator}.title` : 'conv.hero.title')}</h1>
          <p>{t(creator ? `conv.hero.${creator}.sub` : 'conv.hero.sub')}</p>
        </div>
        {!creator && <div className={css.pickRow}>
          <label className={css.picker}><IconFolder size={14} />
            <Select aria-label={t('conv.hero.workspace')} value={workspaceId} onChange={onWorkspace} options={[...workspaces.map((w) => ({ value: w.id, label: w.name })), { value: '', label: t('conv.hero.noWorkspace') }]} /></label>
          <label className={css.picker}><IconSparkle size={14} />
            <Select aria-label={t('conv.hero.preset')} value={preset} onChange={onPreset} options={PRESETS.map((p) => ({ value: p, label: t('conv.preset.' + p) }))} /></label>
        </div>}
        {children}
        <div className={css.ideas} role="list" aria-label={t('conv.hero.ideas')}>
          {IDEAS.slice(0, creator ? 3 : 4).map(({ n }) => { const k = creator ? `conv.hero.${creator}.idea` : 'conv.hero.idea'; return (
            <button key={n} type="button" role="listitem" className={css.idea} onClick={() => { onSuggestion(t(k + n)) }}>
              <span className={css.ideaText}><strong>{t(k + n)}</strong><small>{t(k + n + 'Sub')}</small></span>
            </button>
          ) })}
        </div>
        {!creator && recent.length > 0 && (
          <div className={css.recent}><h2>{t('conv.hero.recent')}</h2>
            <div className={css.recentCard}>
              {recent.map((s) => (
                <button key={s.id} type="button" className={css.recentRow} onClick={() => { navigate(ROUTES.session(s.id)) }}>
                  <span className={css.recentTitle}>{loc(s.title, lang)}</span>
                  {sessionStatus(s) !== 'done' && <StatusChip status={sessionStatus(s)} label={t('conv.status.' + sessionStatus(s))} />}
                  <time>{f.rel(s.updatedAt)}</time>
                </button>))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
