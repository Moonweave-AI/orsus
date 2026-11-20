/**
 * EmptyHero (D1): the new-session hero with brand mark, workspace picker, agent preset and the composer.
 * Slots `conversation.hero.*` in the product. Lands in `ui-conversation` (preset picker in `ui-agent-preset`,
 * workspace picker in `ui-workspace`).
 */
import type { ReactNode } from 'react'
import { CantiluneMark } from '@prim/CantiluneMark.tsx'
import { Select } from '../../ds/index.ts'
import { IconFolder } from './icons.tsx'
import { loc, useFormat, useLang, useT } from '../../i18n/index.ts'
import { useStore } from '../../store/index.ts'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import css from './conversation.module.css'

export const PRESETS = ['general', 'coder', 'researcher', 'writer'] as const

export function EmptyHero({ workspaceId, onWorkspace, preset, onPreset, onSuggestion, children }: { workspaceId: string; onWorkspace: (id: string) => void; preset: string; onPreset: (p: string) => void; onSuggestion: (text: string) => void; children: ReactNode }) {
  const t = useT(); const lang = useLang(); const f = useFormat()
  const workspaces = useStore((s) => s.c.workspaces.filter((w) => !w.deletedAt))
  const recent = useStore((s) => [...s.c.sessions].filter((x) => !x.deletedAt && !x.archivedAt).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 3))
  const ideas = [t('conv.hero.idea1'), t('conv.hero.idea2'), t('conv.hero.idea3'), t('conv.hero.idea4')]
  return (
    <div className={css.heroRoot}>
      <div className={css.heroCol}>
        <div className={css.brand}>
          <CantiluneMark size={44} />
          <h1>{t('conv.hero.title')}</h1>
          <p>{t('conv.hero.sub')}</p>
        </div>
        <div className={css.pickRow}>
          <label className={css.picker}><IconFolder size={14} />
            <Select aria-label={t('conv.hero.workspace')} value={workspaceId} onChange={onWorkspace} options={[...workspaces.map((w) => ({ value: w.id, label: w.name })), { value: '', label: t('conv.hero.noWorkspace') }]} /></label>
          <label className={css.picker}>{t('conv.hero.preset')}
            <Select aria-label={t('conv.hero.preset')} value={preset} onChange={onPreset} options={PRESETS.map((p) => ({ value: p, label: t('conv.preset.' + p) }))} /></label>
        </div>
        {children}
        <div className={css.suggestions}>{ideas.map((x) => <button key={x} type="button" className={css.sugg} onClick={() => { onSuggestion(x) }}>{x}</button>)}</div>
        {recent.length > 0 && (
          <div className={css.recent}><h2>{t('conv.hero.recent')}</h2>
            {recent.map((s) => <button key={s.id} type="button" className={css.recentRow} onClick={() => { navigate(ROUTES.session(s.id)) }}><span>{loc(s.title, lang)}</span><time>{f.rel(s.updatedAt)}</time></button>)}</div>
        )}
      </div>
    </div>
  )
}
