/** Session goal bar demo (F4): the GoalBar as it appears above a conversation composer, with local state standing in for `goals.*`. */
import { useState } from 'react'
import { Avatar, Button, TextArea, toast } from '../../ds/index.ts'
import { Page } from '../../app/Page.tsx'
import { GoalBar, type SessionGoal } from '../../domain/ui-goal/GoalBar.tsx'
import { useT } from '../../i18n/index.ts'
import './i18n.ts'
import css from './goals.module.css'

export function GoalBarDemo() {
  const t = useT()
  const [goal, setGoal] = useState<SessionGoal | null>({ text: t('goalDemo.sample'), status: 'active', turns: 3, budget: 8 })
  const patch = (p: Partial<SessionGoal>): void => { setGoal((g) => (g ? { ...g, ...p } : g)) }
  return (
    <Page title={t('goalDemo.title')} subtitle={t('goalDemo.sub')} width="content">
      <div className={css.demoFrame}>
        <div className={css.demoChat}>
          <div className={css.demoMsg}><span className={css.demoWho}><Avatar kind="human" name="Lin Zhou" size={20} />Lin Zhou</span><p>{t('goalDemo.m1')}</p></div>
          <div className={css.demoMsg}><span className={css.demoWho}><Avatar kind="agent" name="Warp" size={20} />Warp</span><p>{t('goalDemo.m2')}</p></div>
        </div>
        <div className={css.demoComposer}>
          <GoalBar goal={goal}
            onSet={(text) => { setGoal({ text, status: 'active', turns: 0, budget: 8 }); toast({ title: t('goalDemo.set'), tone: 'success' }) }}
            onPause={() => { patch({ status: 'paused' }) }} onResume={() => { patch({ status: 'active' }) }}
            onComplete={() => { patch({ status: 'complete' }); toast({ title: t('goalDemo.done'), tone: 'success' }) }}
            onClear={() => { const g = goal; setGoal(null); if (g) toast({ title: t('goalDemo.cleared'), tone: 'info', durationMs: 8000, action: { label: t('common.undo'), onClick: () => { setGoal(g) } } }) }} />
          <TextArea rows={2} aria-label={t('goalDemo.composer')} placeholder={t('goalDemo.composer')} />
          <div className={css.demoBar}>
            <Button size="sm" variant="ghost" onClick={() => { setGoal((g) => (g && g.status === 'active' ? { ...g, turns: Math.min(g.budget, g.turns + 1) } : g)) }} disabled={!goal || goal.status !== 'active'}>{t('goalDemo.turn')}</Button>
          </div>
        </div>
      </div>
      <p className={css.demoNote}>{t('goalDemo.note')}</p>
    </Page>
  )
}
