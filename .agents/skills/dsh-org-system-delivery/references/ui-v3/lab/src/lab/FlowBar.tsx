/** Flow player bar: caption, step n of N, previous / next / restart / exit. */
import { Button, IconArrowRight, IconChevronLeft } from '../ds/index.ts'
import { getFlow } from '../app/flows.ts'
import { loc, useLang, useT } from '../i18n/index.ts'
import { enterStep, stopFlow } from './flowPlayer.ts'
import { useLabBus } from './useLabState.ts'
import css from './Lab.module.css'

export function FlowBar() {
  const t = useT()
  const lang = useLang()
  const bus = useLabBus()
  const flow = bus.flowId ? getFlow(bus.flowId) : undefined
  if (!flow) return null
  const step = flow.steps[bus.flowStep]
  const last = bus.flowStep >= flow.steps.length - 1
  return (
    <div className={css.flowBar} role="region" aria-label={t('lab.flow')}>
      <div className={css.flowHead}><span className={css.flowId}>{flow.id}</span><strong>{loc(flow.title, lang)}</strong><span className={css.muted}>{t('lab.step', { n: bus.flowStep + 1, total: flow.steps.length })}</span></div>
      <p className={css.caption} aria-live="polite">{step ? loc(step.caption, lang) : ''}</p>
      <div className={css.flowBtns}>
        <Button size="sm" icon={<IconChevronLeft size={14} />} disabled={bus.flowStep === 0} onClick={() => { void enterStep(flow.id, bus.flowStep - 1) }}>{t('lab.prev')}</Button>
        <Button size="sm" variant="accent" disabled={last} onClick={() => { void enterStep(flow.id, bus.flowStep + 1) }}>{t('lab.next')}<IconArrowRight size={14} /></Button>
        <Button size="sm" variant="ghost" onClick={() => { void enterStep(flow.id, 0) }}>{t('lab.restart')}</Button>
        <Button size="sm" variant="ghost" onClick={stopFlow}>{t('lab.exitFlow')}</Button>
      </div>
    </div>
  )
}
